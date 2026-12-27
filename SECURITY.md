# Security

## Report a problem

Please do not open an issue. Use [Report a vulnerability](https://github.com/albertocanojaen/forge/security/advisories/new), which only the maintainer can read. Say what somebody could do, how to repeat it, and which version you used. Never send a real key.

One person maintains Forge in their free time, so there is no promised time for an answer.

## Versions

Until version 1.0, only the newest release gets corrections.

## What Forge protects

- A run starts only when the person who added the label can write to the repo.
- The job that runs the agent has only the key of the agent, and a token that can read the repo.
- The jobs that can write never run code of the repo or of the agent.
- A change of a protected path, such as `.github/`, is not published.
- Forge merges nothing by itself.

A way around one of these is a security problem, and so is a page of `forge ui` that another website or computer can use.

## What is known

The job of the agent can reach the network, so text in an issue could trick the agent into sending away its key. Use a separate key with a low spending limit, use Forge only where you trust everyone who can edit issues, and read an issue before you label it. The [known limits](README.md#known-limits) have the rest.
