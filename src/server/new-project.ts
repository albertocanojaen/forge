import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Terminals } from "../agent/terminal.js";
import { ExplainedError } from "../core/failure.js";
import type { McpServer } from "../core/mcp.js";
import {
  addedTo,
  issueBody,
  type NewRepo,
  newProjectPrompt,
  newReposOf,
  type Plan,
  type ProjectStart,
  parsePlan,
} from "../core/plan.js";
import type { Restriction } from "../core/restrictions.js";
import { compose, mcpOf, restrictionsOf, withNeeds } from "../core/template.js";
import type { Api } from "../github/api.js";
import {
  createLabels,
  createRepo,
  firstCommit,
  firstPush,
  type Person,
  protectBranches,
  readOwners,
  readPerson,
  repoId,
} from "../github/new-repo.js";
import { createStories, type ReviewedStory } from "../github/plan.js";
import type { Package } from "../github/setup.js";
import { scaffold } from "../scaffold.js";
import type { OwnTemplate } from "../templates.js";
import type { OwnTemplates } from "./own-templates.js";
import {
  addBundles,
  type BundleChoice,
  type SuggestedBundle,
  suggestBundles,
} from "./project-bundles.js";
import type { RepoList } from "./repo-list.js";

/** What stays on disk, so that another try goes on where the last one stopped. */
const savedSchema = z.object({
  /** The repo that Forge created. Nothing is written to a repo with another id. */
  id: z.int().positive().optional(),
  commit: z.string().optional(),
  /** What the commit was made from. */
  source: z.string().optional(),
  pushed: z.boolean().default(false),
});
type Saved = z.infer<typeof savedSchema>;

export type ReviewedRepo = {
  name: string;
  template: string;
  /** For a template that does not come with Forge. */
  from?: OwnTemplate | undefined;
  /** Also those that others need. */
  parts: { id: string; description: string }[];
  /** They run on this computer. */
  commands: string[];
  /** Those of the template first. They hold as long as the project is there. */
  restrictions: Restriction[];
  /** Those that the plan chose. */
  mcp: McpServer[];
  /** Those of the harness for the packages of this repo. A person can leave some out. */
  bundles: SuggestedBundle[];
};
export type ProjectReview = {
  /** Of the repo, or of the workspace when there are several. */
  name: string;
  brief: string;
  owners: string[];
  repos: ReviewedRepo[];
  decisions: Plan["decisions"];
  /** The commit of the harness. Without one, GitHub could not give it. */
  harness?: string | undefined;
  stories: (ReviewedStory & { repo?: string | undefined })[];
};
export type ProjectJob = {
  owner: string;
  name: string;
  repos: string[];
  state: "working" | "done" | "failed";
  /** What was done, and last what is going on or went wrong. */
  steps: string[];
  error?: string;
};
export type ProjectRequest = {
  text: string;
  owner: string;
  private: boolean;
  /** The draft that it is from. */
  plan?: number;
  bundles?: BundleChoice | undefined;
  /** Where its repos go. Without it, a new one has the name of the project. */
  workspace?: string | undefined;
};

const NO_RULES =
  "GitHub keeps no rules for the branches of this repo, because a private repo needs a paid plan for that. The checks of each pull request still say what is wrong and which button to use";

/** A plan that says which repos it starts. */
type Checked = { plan: Plan; name: string; all: NewRepo[] };

export type ProjectOptions = {
  /** Has a folder for each new repo. */
  root: string;
  api: Api;
  token: () => Promise<string>;
  own: Package;
  repos: RepoList;
  terminals: Terminals;
  templates: OwnTemplates;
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
    const all = newReposOf(plan);
    const name = plan.product?.name ?? plan.project?.name;
    if (!name) {
      throw new ExplainedError(
        'The plan has no "project" with a name and a template. Ask your agent to add it, and check the plan again.',
      );
    }
    // Says what is wrong with a template before anything starts.
    for (const { name, template, parts, mcp } of all) {
      const { manifest } = templates.choice(template);
      restrictionsOf(manifest, parts, addedTo(plan, name));
      mcpOf(manifest, parts, mcp);
    }
    return { plan, name, all };
  }

  /** The work for one repo, in steps that can each be done again. */
  function workOn(owner: string, plan: Plan, project: NewRepo, chosen?: BundleChoice) {
    const repo = `${owner}/${project.name}`;
    const folder = join(root, ...repo.toLowerCase().split("/"));
    const app = join(folder, project.name);
    const file = join(folder, "state.json");
    const { from } = templates.choice(project.template);
    const picked = chosen?.repos[project.name] ?? [];
    const source = createHash("sha256")
      .update(
        JSON.stringify([
          project,
          from,
          plan.brief,
          plan.decisions,
          plan.restrictions,
          plan.product,
          own,
          ...(chosen && picked.length > 0 ? [chosen.commit, picked] : []),
        ]),
      )
      .digest("hex");
    let saved: Saved = savedSchema.parse(
      existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {},
    );
    const save = (change: Partial<Saved>) => {
      saved = { ...saved, ...change };
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.new`, JSON.stringify(saved));
      renameSync(`${file}.new`, file);
    };
    return {
      repo,
      async look() {
        const there = await repoId(api, repo);
        if (there !== undefined && there !== saved.id) {
          throw new ExplainedError(
            `${repo} exists already, and Forge did not create it for this plan, so nothing was changed. Choose another name in the plan.`,
          );
        }
        // Somebody deleted the repo of an earlier try, so all of it starts again.
        if (there === undefined && saved.id !== undefined) save({ id: undefined, pushed: false });
      },
      async make(person: Person, onStep: (step: string) => void) {
        const same = saved.commit && saved.source === source && existsSync(join(app, ".git"));
        if (saved.pushed || same) return;
        const template = templates.read(project.template);
        await make({ parent: folder, plan: { ...plan, project }, template, own, onStep });
        if (chosen && picked.length > 0) {
          onStep("Adding the bundles of the harness");
          await addBundles(api, app, chosen.commit, picked);
        }
        save({ commit: await firstCommit(app, person), source });
      },
      async publish(person: Person, hidden: boolean, onStep: (step: string) => void) {
        if (saved.pushed) return;
        if (saved.id === undefined) {
          onStep(`Creating ${repo}`);
          save({ id: await createRepo(api, { repo, hidden, person }) });
        }
        onStep(`Pushing ${repo}`);
        const commit = saved.commit ?? "";
        await firstPush(app, { commit, url: urlOf(repo), token: await token() });
        onStep(`Setting up the branches of ${repo}`);
        const { manifest } = templates.choice(project.template);
        const all = restrictionsOf(manifest, project.parts, addedTo(plan, project.name));
        if (!(await protectBranches(api, repo, all.length > 0))) {
          onStep(NO_RULES);
        }
        save({ pushed: true });
      },
      clean: () => rmSync(app, { recursive: true, force: true }),
    };
  }

  /** Puts all repos of a project in one workspace, and leaves the others that are there. */
  function group(name: string, made: string[]) {
    const old = repos.workspaces().find((one) => one.name.toLowerCase() === name.toLowerCase());
    if (!old) return void repos.save({ name, repos: made, parallel: 2 });
    const rest = old.repos.filter((repo) => !made.includes(repo));
    repos.save({ ...old, repos: [...rest, ...made] }, old.name);
  }

  async function create(
    job: ProjectJob,
    { plan, name, all }: Checked,
    { private: hidden, plan: draft, bundles, workspace }: ProjectRequest,
  ) {
    const onStep = (step: string) => void job.steps.push(step);
    const works = all.map((project) => workOn(job.owner, plan, project, bundles));

    onStep("Looking at GitHub");
    const person = await readPerson(api);
    for (const work of works) await work.look();
    // All that can fail on this computer comes before the first change on GitHub.
    for (const work of works) {
      await work.make(person, (step) => onStep(works.length > 1 ? `${work.repo}: ${step}` : step));
    }
    for (const work of works) await work.publish(person, hidden, onStep);
    group(workspace ?? name, job.repos);

    onStep("Creating the labels and issues");
    for (const { repo } of works) await createLabels(api, repo);
    const [first = ""] = job.repos;
    const keys = plan.stories.map(({ key }) => key);
    const repoOf = ({ repo }: { repo?: string | undefined }) =>
      repo ? `${job.owner}/${repo}` : first;
    const { error } = await createStories(api, repoOf, plan, keys);
    if (error) throw new ExplainedError(error);
    await terminals.moveDraft(first, draft);
    for (const work of works) work.clean();
  }

  return {
    templates,

    /** For any agent. */
    prompt: (start?: ProjectStart) => newProjectPrompt(templates.list(), start),

    /** Says what is wrong with a choice before an agent gets it. */
    checkStart({ template, parts }: ProjectStart): void {
      withNeeds(templates.choice(template).manifest, parts);
    },

    /** What would be created. Only reads. */
    async review(text: string): Promise<ProjectReview> {
      const { plan, name, all } = read(text);
      const [owners, harness] = await Promise.all([
        readOwners(api),
        suggestBundles(
          api,
          all.map(({ name, template, parts }) => ({
            name,
            files: () => compose(templates.read(template), parts, name),
          })),
        ),
      ]);
      return {
        name,
        brief: plan.brief,
        owners,
        harness: harness?.commit,
        repos: all.map((project) => {
          const { manifest, from } = templates.choice(project.template);
          return {
            name: project.name,
            template: manifest.name,
            from,
            parts: withNeeds(manifest, project.parts).map((id) => ({
              id,
              description: manifest.parts[id]?.description ?? "",
            })),
            commands: manifest.commands,
            restrictions: restrictionsOf(manifest, project.parts, addedTo(plan, project.name)),
            mcp: mcpOf(manifest, project.parts, project.mcp),
            bundles: harness?.of.get(project.name) ?? [],
          };
        }),
        decisions: plan.decisions,
        stories: plan.stories.map((story) => ({
          key: story.key,
          title: story.title,
          text: issueBody(story, new Map()),
          needs: story.needs,
          repo: story.repo,
        })),
      };
    },

    /** Starts the work and does not wait for it. */
    async start(request: ProjectRequest): Promise<ProjectJob> {
      const { text, owner } = request;
      const checked = read(text);
      if (!(await readOwners(api)).includes(owner)) {
        throw new ExplainedError(`Your login has no account or organization ${owner}.`);
      }
      if (job?.state === "working") {
        throw new ExplainedError(
          `Forge is still creating ${job.owner}/${job.name}. Wait until it is done.`,
        );
      }
      const now: ProjectJob = {
        owner,
        name: checked.name,
        repos: checked.all.map(({ name }) => `${owner}/${name}`),
        state: "working",
        steps: [],
      };
      job = now;
      create(now, checked, request).then(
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
