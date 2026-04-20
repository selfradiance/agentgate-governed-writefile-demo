# agentgate-governed-writefile-demo

## What This Repo Is

This is a tiny reference demo repo for one narrow path through the existing ecosystem:

1. create or load an identity
2. lock a bond in AgentGate
3. authenticate through MCP Firewall
4. make one governed `write_file` call
5. rely on MCP Firewall's independent on-disk verification
6. inspect the final resolution and the audit artifact

It is not a framework, starter kit, SDK, or multi-tool example.

## What It Proves

This repo proves one concrete claim:

- a governed `write_file` call can be mediated by AgentGate and MCP Firewall
- the final decision does not have to trust upstream-reported success alone
- the firewall can resolve the action from the observed file effect on disk

The success path shows a real file write that verifies cleanly.

The failure path shows an upstream that claims success but does not produce the target file, and the firewall resolves that action as `failed`.

## Why It Exists

AgentGate already has the identity, bond, execute, and resolve flow.

MCP Firewall already has the strongest current narrow proof on the `write_file` surface with independent postcondition verification on disk.

This repo exists to bridge those two into one first-run, outsider-readable path without widening the scope.

## Architecture

```mermaid
flowchart LR
  CLI["This demo CLI"] --> AG["AgentGate<br/>repo-local DB"]
  CLI --> FW["MCP Firewall"]
  FW --> UP["Upstream write_file server"]
  UP --> ROOT["./demo/governed-root"]
  FW --> AUDIT["FIREWALL_OUTCOME<br/>stdout + saved JSON"]
```

## Prerequisites

- Node.js 20+
- A local checkout of `agentgate`
- A local checkout of `agentgate-mcp-firewall`
- `npm install` already run in those sibling repos

By default this demo expects the three repos to sit next to each other:

```text
parent-directory/
  agentgate/
  agentgate-mcp-firewall/
  agentgate-governed-writefile-demo/
```

If your checkouts live elsewhere, set `AGENTGATE_REPO_PATH` and `MCP_FIREWALL_REPO_PATH` in `.env`.

## Exact First-Run Steps

### 1. Install dependencies in the sibling repos

```bash
cd ../agentgate && npm install
cd ../agentgate-mcp-firewall && npm install
cd ../agentgate-governed-writefile-demo && npm install
```

### 2. Optionally copy `.env.example`

You only need this if your sibling repo paths or ports differ from the defaults.

```bash
cp .env.example .env
```

### 3. Run the success demo

```bash
npm run demo:success
```

### 4. Run the failure demo

```bash
npm run demo:failure
```

You do not need to manually start AgentGate, the upstream, or MCP Firewall for these commands. The CLI starts them for the demo run and shuts them down afterward.

## Success Demo

```bash
npm run demo:success
```

What it does:

- starts a dedicated local AgentGate instance in-process
- stores the AgentGate SQLite database in `./demo/output/agentgate.sqlite`
- creates or loads three identities from `./demo/output/identities/`
- locks a small firewall bond and a small caller bond
- starts the real filesystem-backed upstream through the firewall repo's wrapper fixture
- starts the real MCP Firewall with a `write_file`-only policy and one governed root
- authenticates the MCP session with a signed `authenticate` call
- calls governed `write_file`
- verifies the resulting file on disk
- saves the parsed firewall outcome JSON

## Failure Demo

```bash
npm run demo:failure
```

What it does:

- reuses the same local AgentGate database and identity files if they already exist
- locks fresh demo bonds
- starts the firewall repo's compromised upstream fixture in `noop` mode
- lets the firewall startup canary succeed
- makes one governed `write_file` call that the upstream claims succeeded
- observes that the target file never appeared on disk
- shows the firewall resolving that action as `failed`
- saves the parsed firewall outcome JSON

This failure path is deliberate and mechanical. It is meant to show that the governed path does not blindly trust a success claim from upstream.

## What You Should See

For the success demo:

- one raw `FIREWALL_OUTCOME` line in stdout
- `verification.status: verified`
- `finalResolution: success`
- a real file written at the target path
- a saved parsed audit JSON file

For the failure demo:

- one raw `FIREWALL_OUTCOME` line in stdout
- `verification.status: failed`
- `reasonCode: target_missing`
- `finalResolution: failed`
- no file at the requested target path
- a saved parsed audit JSON file

## Where To Inspect The Written File

Success target:

```text
./demo/governed-root/success/hello-from-agentgate.txt
```

Failure target that should remain missing:

```text
./demo/governed-root/failure/expected-but-missing.txt
```

## Where To Inspect The Firewall Outcome Artifact / Log

Raw firewall audit line:

- printed to stdout during each run as `FIREWALL_OUTCOME {...}`

Parsed JSON copies saved by this repo:

```text
./demo/output/success-firewall-outcome.json
./demo/output/failure-firewall-outcome.json
```

## Scope / Non-Goals

This repo does not try to be any of the following:

- a generic bonded-agent template
- a reusable framework
- a multi-tool example
- a multi-agent example
- an SDK package
- a dashboard
- a plugin system
- a broad "bring your own logic" scaffold

It governs one tool only:

- `write_file`

It governs one root only:

- `./demo/governed-root`

## How This Relates To AgentGate And MCP Firewall

This repo does not replace either upstream repo.

- `agentgate` provides the real identity, bond, execute, and resolve machinery.
- `agentgate-mcp-firewall` provides the real authenticated MCP gateway and the real `write_file` verifier.
- this repo keeps the code surface small and wires those two together into one inspectable path

The demo intentionally uses the real local code from those sibling repos rather than re-implementing their logic here.

## Notes On Local State

This repo keeps its generated state inside `./demo/`:

- AgentGate DB: `./demo/output/agentgate.sqlite`
- identity files: `./demo/output/identities/`
- success audit JSON: `./demo/output/success-firewall-outcome.json`
- failure audit JSON: `./demo/output/failure-firewall-outcome.json`
- governed file output: `./demo/governed-root/`

That keeps the demo inspectable and avoids writing demo artifacts into the sibling repos.
