# Revocable On-Demand Personal Agents on DeepSeek Harness (`dsh-personal-bundle`)

> **Bilingual Architecture Proposal & Technical RFC Pack**  
> Designed for submitting to [`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness) Discussions / Issues and publishing directly on GitHub.

---

## Document Map / 文档导航

| Document | Audience & Purpose | English | 中文 |
|---|---|---|---|
| **1. Concise Pitch / Discussion Post** (~3 min read) | Ready-to-post GitHub Discussion / RFC summary: core thesis, DSH gap table, one-glance Mermaid architecture, 2-instance walkthrough, 4 minimal core asks, and open maintainer questions. | [01-pitch-en.md](./01-pitch-en.md) | [01-pitch-zh.md](./01-pitch-zh.md) |
| **2. Detailed Technical RFC & Plugin Spec** | Full engineering specification aligned with `deepseek-ai/deepseek-harness` packages (`@deepseek-ai/cordis`, `dsh-agent`, `dsh-scope`, `dsh-tools`, `dsh-session`, `dsh-user-approval`, `dsh-mcp-client`, `dsh-skill`, `dsh-schedule`, `extensions/*`): TypeScript seams, 17-plugin Three-Role matrix, `cordis.patch.yml`, state machines, Vault/ABAC/compute pushdown, and phased PoC/chaos validation plan. | [02-rfc-architecture-en.md](./02-rfc-architecture-en.md) | [02-rfc-architecture-zh.md](./02-rfc-architecture-zh.md) |

---

## Core Design Strategy at a Glance

- **Respects DSH's "No Privileged Core" Philosophy:** Proposes only **4 tiny, strictly backward-compatible core seams** in `packages/core/*` (`dsh-agent`, `dsh-tools`, `dsh-scope`, `dsh-session`).
- **Composable Upper Profile (`@deepseek-ai/dsh-personal-bundle`):** Maps the complete three-plane revocable personal agent architecture onto 5 pluggable Cordis plugin domains layered non-destructively over `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` via `cordis.patch.yml`.
- **Out-of-Tree First:** Starts with a Stage 0 PoC on unmodified `dsh` before submitting focused, standalone upstream PRs for individual core seams.

---

## Recommended GitHub Publishing & Submission Workflow / 投递与发布操作清单

1. **Publish this repository/folder on your GitHub first** so the Detailed Technical RFC has a permanent public URL (e.g., `https://github.com/<your-user>/<your-repo>/blob/main/docs/deepseek-harness-proposal/02-rfc-architecture-en.md`).
2. **Post to `deepseek-ai/deepseek-harness` Discussions** (under *Ideas* or *Architecture / RFC*):
   - Copy the body of [01-pitch-en.md](./01-pitch-en.md);
   - Replace the relative link `[02-rfc-architecture-en.md](./02-rfc-architecture-en.md)` with your published GitHub URL from Step 1 (and optionally include a link to [01-pitch-zh.md](./01-pitch-zh.md) / [02-rfc-architecture-zh.md](./02-rfc-architecture-zh.md));
   - Keep the 4 closing questions for maintainers—they invite concrete, low-friction replies rather than an all-or-nothing approval.
3. **Follow up with Stage 0 PoC:** Once maintainers signal which core seams fit their roadmap (especially around `#7245` / `AgentRegistry` and `dispose()` hooks), link your Stage 0 `cordis.patch.yml` PoC right inside the same discussion thread.
