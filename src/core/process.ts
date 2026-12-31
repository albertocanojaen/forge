/**
 * How software is made with Forge, from the idea to production. The agent that plans gets this text,
 * and each new project has it in `docs/PROCESS.md`, so people and agents follow the same steps.
 */
export const PROCESS = `## Who does what

- A **person** decides: the goal, the architecture, the restrictions, what goes in a sprint, and what is merged and released.
- The **agent that plans** talks with the person. It asks, recommends, warns, and writes the plan. It never decides alone and writes no code.
- The **agent that builds** runs in CI. It gets one story, the instructions and the restrictions, and nothing else. It cannot run commands or see a secret. It can ask only before it writes code, when two criteria contradict each other or one can mean two things, and then the story waits for the person. It can add a package that the story needs. The proof names each new one, and a person looks at it before the merge.
- **Forge** checks what a machine can check, and shows the proof for each criterion.

## The steps

### 1. Product

Find out who uses it, what they do today, and what is better afterwards. Name the one thing that the first version must do well, and what it leaves out. Ask what would make the project fail.

**Done when** the person agrees with a brief of a few sentences.

### 2. Architecture

Decide the shape, the apps, the data, the services and the delivery. For each choice say what it costs now, what it costs later, and what would make you change it. Take the simplest one that meets the goal:

- One repo, until other teams, other access or another language need several.
- One API that owns the rules and the data. A page and a mobile app ask the API.
- A worker only for what is slow, can fail, or must happen later.
- One package for what two apps share, and nothing else shared.
- A service from outside sits behind one small interface, so that tests use a fake and it can be replaced.

**Done when** each topic has a decision with its real reason.

### 3. Data and hosting

- **Kind of data:** Postgres for what belongs together or must be right, such as people, orders and money. Files such as pictures go in S3 or a service like it, with only their name in Postgres. Leave out other databases until a measured need shows up.
- **Who may see it:** write down which data is private, who may read it, where it may be stored by law, and when it is deleted.
- **Where it runs:** one VPS with Docker for staging and production is cheap and enough for most first versions. Take two servers when a mistake on staging must never slow production. Take a managed database when nobody wants to care for backups and updates, or when an hour without service costs more than it does.
- **When it breaks:** agree on how much data may be lost and how long it may be down. Backups must be on another place too, and somebody must have put one back once.
- **Changing it:** a migration works with the old version of the apps too, because both run during a deployment.

**Done when** the person knows the monthly cost, where the data is, and what happens when the server is gone.

### 4. Restrictions

Agree on what always holds and what must never happen. These come before every story. Prefer a few that matter, each with a check that a machine can do. When a story and a restriction do not fit, the restriction wins, and only a person changes it.

**Done when** the person has read every restriction and agreed.

### 5. Sprint

A new goal starts with a spec in \`specs/\`: the goal, its parts, the decisions and the open questions. The person reads it in a pull request, and the stories come only after the merge. Each story covers one part.

One sprint has one goal that a person can try at the end. Take the smallest set of stories that reaches it:

- First what is risky or unknown, and what others build on.
- Each story goes through all layers and shows something, not "the database" and then "the page".
- Each story is one small pull request, with criteria that a test can check, also for what goes wrong: no access, wrong input, nothing there, a service that does not answer.
- What needs a secret or an account is a task of a person, and comes before the stories that need it.

**Done when** the person has read each story and created the issues.

### 6. Build

The person starts a few stories at a time, those without open blockers first. Forge runs the agent in CI, tests the result, and opens a draft pull request with the proof. When a run stops, correct the story and not the code: a story that is too large or not clear is the usual cause.

### 7. Review and merge

The person looks at the proof, at the restrictions without a check, and at names, access and errors. Then:

- A change goes into \`develop\` with "Squash and merge", and staging gets it.
- A release goes from \`develop\` into \`main\` with "Create a merge commit", and production gets what staging had.
- An urgent correction goes from \`hotfix/…\` into \`main\`, and \`main\` comes back into \`develop\`, both with "Create a merge commit".

### 8. End of the sprint

Try the goal on staging. Release it. Write down in one line each: what is done, what is not and why, what was learned. A decision that was wrong is changed in \`docs/ARCHITECTURE.md\`. A mistake that came twice becomes a restriction or a line in \`AGENTS.md\`. Then the next sprint starts at step 5, or at step 2 when the goal needs another architecture.`;

export const processText = `# How we work

${PROCESS}
`;
