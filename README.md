# Uptime check

Checks one web address on a schedule and keeps each result in the customer's own AWS account. The results never
leave that account.

This repo is a sample vendor app, shipped to customers with [Nuon](https://nuon.co). Everything the vendor writes is
here: the check, its Terraform module, and its Nuon app config. Nothing in it is specific to any one installer or
dashboard; any tool that reads Nuon's app config can show and install it.

## What's here

| Folder | What it holds |
|---|---|
| `app/` | The check: one Lambda handler (`check.js`) and its tests |
| `tofu-onprem.json` | Tofu's manifest: the one file Tofu's on-prem delivery reads first, naming the Nuon config folder ([below](#tofus-manifest)) |
| `deploy/nuon/` | Nuon's app config: the TOML files Nuon reads from git, the roles' policies (`permissions/`), the installer settings (`installer.json`, `installer.theme.json`), and the Terraform module (`terraform/`) |
| `deploy/build.mjs` | Builds `deploy/nuon/terraform/check.zip`, the function the module deploys, from `app/check.js` |

`npm test` runs the tests. You need Node.js 22 or newer and no `npm install`: the check has no dependencies.

## Ship with Nuon

`deploy/nuon/` is a standard Nuon app config folder, laid out like Nuon's
[example app configs](https://github.com/nuonco/example-app-configs). Nuon reads it from git through an app branch:
`deploy/nuon/branch.toml` tracks this repo's `nuon` branch, so a push there that changes `deploy/nuon/` starts a run.
The run builds the module and rolls it out to the installs on that branch, with a plan and an approval at each step.

First push the config to the `nuon` branch. Then, once, with the [Nuon CLI](https://docs.nuon.co/cli) signed in
(`nuon auth login`):

```sh
git push origin HEAD:nuon
nuon apps create --name=uptime-check
nuon apps select
nuon branches sync --file deploy/nuon/branch.toml --confirm
```

From then on, each push to `nuon` that changes `deploy/nuon/` ships. A release changes `app_version` in
`deploy/nuon/components/0-uptime-check.toml`. Create each customer's install on the `nuon` app branch.

### The installer settings

`deploy/nuon/installer.json` holds this app's settings for
[Nuon's installer](https://docs.nuon.co/config-ref/installer.md), using only Nuon's installer fields: its name,
description, links to this repo, and the text a customer sees once the install is running.

The installer's brand colour is not one of Nuon's fields, so it sits apart, in `deploy/nuon/installer.theme.json`
(`{ "accent": "#b45309" }`). An installer that has no use for it can leave it out.

### Tofu's manifest

`tofu-onprem.json`, at the top of the repository, is the one file Tofu's on-prem delivery reads to deliver this app.
It names the Nuon config folder (`deploy/nuon`), no app address (the check has no page of its own to open, so
`appUrl` is `null`), the Regions customers may install in, and how often a customer approves: `first` asks for the
setup plan and the app's first plan of each run, and applies the rest of that run on its own. Tofu checks the file and
the folder it names, then lists what it will do, before anything is made. Nuon never reads it, so a push that changes
only this file starts no Nuon run (`branch.toml` runs on `deploy/nuon/**`).

## What a customer's install makes

The customer's AWS admin creates Nuon's setup stack in their account. It starts Nuon's installer machine there, which
builds the module in `deploy/nuon/terraform`:

- the results table (DynamoDB), which deletes each result 30 days after its check;
- the check (Lambda), its role and its log group;
- the schedule (EventBridge Scheduler) and the role it runs the check with;
- the permissions boundary of the module's two roles.

The customer chooses two settings in Nuon's installer: the https address to check, and the minutes between checks (5,
15 or 60). Each check asks the address for its page once, follows no redirect and reads no body, then writes one row:
when it ran, the status code, how long the answer took, and whether the address was up.

## Cost

AWS bills the customer's account for what runs there. A check every 5 minutes is about 8,760 runs a month, which costs
a few cents in Lambda, Scheduler, DynamoDB, logs and data sent to the address. Nuon's installer machine, its network
exit and public address add about $63.95 a month, always on. Only the schedule runs the check, so nothing else can add
to the bill. (AWS's public prices for US East (Ohio), read 2026-11-27.)

## Safety

- **Nothing outside the account can run it:** it has no sign-in, no public address and no function URL. Only the
  schedule's role may run the function, and only this account's schedules may use that role.
- **The app's permissions:** the check may add results to its own table and write its own logs; the schedule may run
  the check. Nothing else.
- **A release cannot widen them.** Both roles carry one permissions boundary that names the same parts. Nuon's
  provision role, which runs the install's first deploy, may create that boundary; no role may write a new version of
  it, and the roles that ship releases may make or change the app's roles only with it attached.
- **Nuon's roles:** Nuon's installer works through three roles that its setup stack makes
  (`deploy/nuon/permissions/`), none with admin rights. One permissions boundary holds all three to the app's parts and
  those of Nuon's sandbox, each named or tagged for the install, and the removal role may only read and delete them.
  Nuon's sandbox comes from the `main` branch of its repo; a vendor shipping to real customers would pin it.
- **Data:** the table holds only the address checked and each result. Removing the install deletes the table.

## Samples only

The addresses here use `example.com`. The repo holds no real account, address or key.

## License

[Apache-2.0](LICENSE)
