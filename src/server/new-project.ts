import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Terminals } from "../agent/terminal.js";
import { ExplainedError } from "../core/failure.js";
import { issueBody, newProjectPrompt, type Plan, parsePlan } from "../core/plan.js";
import { withNeeds } from "../core/template.js";
import type { Api } from "../github/api.js";
import {
  createLabels,
  createRepo,
  firstCommit,
  firstPush,
  readOwners,
  readPerson,
  repoId,
} from "../github/new-repo.js";
import { createStories, type ReviewedStory } from "../github/plan.js";
import type { Package } from "../github/setup.js";
import { scaffold } from "../scaffold.js";
import type { Templates } from "../templates.js";
import type { RepoList } from "./repo-list.js";

/** What stays on disk, so that another try goes on where the last one stopped. */
const savedSchema = z.object({
  /** The repo that Forge created. Nothing is written to a repo with another id. */
  id: z.int().positive().optional(),
  commit: z.string().optional(),
  pushed: z.boolean().default(false),
});
type Saved = z.infer<typeof savedSchema>;

export type ProjectReview = {
  name: string;
  brief: string;
  owners: string[];
  template: string;
  /** Also those that others need. */
  parts: { id: string; description: string }[];
  decisions: Plan["decisions"];
  commands: string[];
  stories: ReviewedStory[];
};
export type ProjectJob = {
  repo: string;
  state: "working" | "done" | "failed";
  /** What was done, and last what is going on or went wrong. */
  steps: string[];
  error?: string;
};
export type ProjectRequest = { text: string; owner: string; private: boolean };

/** A plan that says which project it is for. */
type Checked = { plan: Plan; project: NonNullable<Plan["project"]> };

export type ProjectOptions = {
  /** Has a folder for each new project. */
  root: string;
  api: Api;
  token: () => Promise<string>;
  own: Package;
  repos: RepoList;
  terminals: Terminals;
  templates: Templates;
  log: (line: string) => void;
  make?: typeof scaffold;
  urlOf?: (repo: string) => string;
};

export type Projects = ReturnType<typeof createProjects>;

/** Creates projects from a plan, one at a time. */
export function createProjects(options: ProjectOptions) {
  const { root, api, token, own, repos, terminals, templates, log, make = scaffold } = options;
  const { urlOf = (repo) => `https://github.com/${repo}.git` } = options;
  let job: ProjectJob | undefined;

  function read(text: string): Checked {
    const plan = parsePlan(text);
    if (plan.project) return { plan, project: plan.project };
    throw new ExplainedError(
      'The plan has no "project" with a name and a template. Ask your agent to add it, and check the plan again.',
    );
  }

  async function create(job: ProjectJob, { plan, project }: Checked, hidden: boolean) {
    const { repo } = job;
    const { name } = project;
    const folder = join(root, ...repo.toLowerCase().split("/"));
    const app = join(folder, name);
    const file = join(folder, "state.json");
    const onStep = (step: string) => void job.steps.push(step);
    let saved: Saved = savedSchema.parse(
      existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {},
    );
    const save = (change: Partial<Saved>) => {
      saved = { ...saved, ...change };
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.new`, JSON.stringify(saved));
      renameSync(`${file}.new`, file);
    };

    onStep("Looking at GitHub");
    const [person, there] = await Promise.all([readPerson(api), repoId(api, repo)]);
    if (there !== undefined && there !== saved.id) {
      throw new ExplainedError(
        `${repo} exists already, and Forge did not create it for this plan, so nothing was changed. Choose another name in the plan.`,
      );
    }
    // Somebody deleted the repo of an earlier try, so all of it starts again.
    if (there === undefined && saved.id !== undefined) save({ id: undefined, pushed: false });

    if (!saved.pushed) {
      // All that can fail on this computer comes before the first change on GitHub.
      if (!saved.commit || !existsSync(join(app, ".git"))) {
        const template = templates.read(project.template);
        await make({ parent: folder, plan: { ...plan, project }, template, own, onStep });
        save({ commit: await firstCommit(app, person) });
      }
      if (saved.id === undefined) {
        onStep(`Creating ${repo}`);
        save({ id: await createRepo(api, { repo, hidden, person }) });
      }
      onStep("Pushing the app");
      const commit = saved.commit ?? "";
      await firstPush(app, { commit, url: urlOf(repo), token: await token() });
      save({ pushed: true });
    }
    repos.add(repo);

    onStep("Creating the labels and issues");
    await createLabels(api, repo);
    const keys = plan.stories.map(({ key }) => key);
    const { error } = await createStories(api, repo, plan, keys);
    if (error) throw new ExplainedError(error);
    await terminals.moveDraft(repo);
    rmSync(app, { recursive: true, force: true });
  }

  return {
    /** For any agent. */
    prompt: () => newProjectPrompt(templates.list()),

    /** What would be created. Only reads. */
    async review(text: string): Promise<ProjectReview> {
      const { plan, project } = read(text);
      const { manifest } = templates.read(project.template);
      return {
        name: project.name,
        brief: plan.brief,
        owners: await readOwners(api),
        template: manifest.name,
        parts: withNeeds(manifest, project.parts).map((id) => ({
          id,
          description: manifest.parts[id]?.description ?? "",
        })),
        decisions: plan.decisions,
        commands: manifest.commands,
        stories: plan.stories.map((story) => ({
          key: story.key,
          title: story.title,
          text: issueBody(story, new Map()),
          needs: story.needs,
        })),
      };
    },

    /** Starts the work and does not wait for it. */
    async start({ text, owner, private: hidden }: ProjectRequest): Promise<ProjectJob> {
      const checked = read(text);
      const { manifest } = templates.read(checked.project.template);
      withNeeds(manifest, checked.project.parts);
      if (!(await readOwners(api)).includes(owner)) {
        throw new ExplainedError(`Your login has no account or organization ${owner}.`);
      }
      if (job?.state === "working") {
        throw new ExplainedError(`Forge is still creating ${job.repo}. Wait until it is done.`);
      }
      const now: ProjectJob = {
        repo: `${owner}/${checked.project.name}`,
        state: "working",
        steps: [],
      };
      job = now;
      create(now, checked, hidden).then(
        () => {
          now.state = "done";
        },
        (error) => {
          now.state = "failed";
          if (error instanceof ExplainedError) now.error = error.message;
          else {
            log(`Error: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`);
            now.error = "Forge made a mistake. The terminal of `forge ui` says more.";
          }
        },
      );
      return now;
    },

    job: () => job,
  };
}
