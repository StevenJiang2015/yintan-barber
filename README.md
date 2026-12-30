# Multi-Tenant Agentic AI Booking SaaS Platform

> **[中文说明 → README.zh-CN.md](./README.zh-CN.md)** · **Demo Video below:**

https://github.com/user-attachments/assets/fafa3ab3-f529-483d-90bd-97f033b1b66d

https://github.com/user-attachments/assets/d17b24b4-0e3a-48ef-ad4e-56ba7eea807e

[![CI](https://github.com/StevenJiang2015/yintan-barber/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/StevenJiang2015/yintan-barber/actions/workflows/ci.yml)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=next.js)
![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Prisma 7](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma)

A production-oriented, **multi-tenant Agentic AI booking platform** built around one strict engineering philosophy:

> **LLMs understand intent and propose actions; deterministic code validates business rules and commits transactions.**

A single scene-agnostic core runtime (`src/core`) powers two commercial **Reference Verticals** enforced by ESLint architectural boundaries (`app/ → scenes/ → core/`):

| Reference Vertical | Path | What It Demonstrates |
| :--- | :--- | :--- |
| **Property Viewing & Daily Rental** *(Flagship)* | [`src/scenes/rental`](src/scenes/rental) | Dual-mode storefront (city-wide marketplace vs. `?p=` private merchant link), Hybrid RRF RAG search, tiered daily pricing, conflict-free viewing slots, side-by-side AI comparison, signed video playback, merchant dashboard & basic reports |
| **Haircut Appointment Booking** *(Reference)* | [`src/scenes/haircut`](src/scenes/haircut) | End-to-end conversational booking, staff confirmation workflow, multi-channel notifications, and reviews running on the exact same shared core |

---

## Business Pain Points Solved

Most LLM booking demos work in a single-user sandbox and fail immediately when exposed to real merchants, concurrent traffic, and real billing. This platform targets five concrete production problems:

1. **Prompt injection & accidental writes** — Free-form model outputs must never write directly to transactional tables.
2. **Hallucinated prices, discounts, and false confirmations** — Telling users a booking card is ready when none was generated destroys merchant trust.
3. **Uncontrolled AI & media bandwidth bills** — Naive multi-turn LLM loops and raw public video URLs can wipe out small-merchant SaaS margins.
4. **Stale RAG embeddings & double-bookings** — Putting live prices/availability into vector stores causes stale quotes; app-layer `if-else` checks race under concurrency.
5. **Cross-tenant data leaks & vertical coupling** — Multi-merchant platforms need strict tenant isolation, quotas, audit trails, and clean plugin separation to scale beyond one industry.

---

## 5 Core Engineering Guardrails

| # | Guardrail | Production Implementation | Key Code |
| :-: | :--- | :--- | :--- |
| **1** | **Zero Direct Write Tools + Signed HITL Commits** | Tools are locked to `read`, `draft`, and `propose` at compile and boot time. Every state-changing booking requires a user click on a confirmation card carrying a short-lived `HS256` signed token; server commits trust only signed token fields. | [`src/core/agent/tool.ts`](src/core/agent/tool.ts), [`src/core/scene.ts`](src/core/scene.ts) |
| **2** | **Deterministic Fact-Checking & UI Reconciliation** | Sub-millisecond, 0-token fact verification checks quoted prices/discounts against tool outputs. A response-vs-UI reconciliation guardrail intercepts false confirmation claims, retracts misleading text, and re-issues the valid picker card. | [`src/core/agent/verify.ts`](src/core/agent/verify.ts), [`src/scenes/rental/reconcile.ts`](src/scenes/rental/reconcile.ts) |
| **3** | **Token & Video CDN Cost Governance** | Deterministic UI actions take a **0-token fast path**. LLM turns use **dual-tier model routing** (`turbo` → `plus` auto-escalation on schema errors) and **Prompt Cache prefix splitting**. Video assets use per-play signed CDN URLs, 2h deduplication, monthly MB metering, and T+1 traffic reconciliation. | [`src/core/agent/`](src/core/agent/), [`src/core/media.ts`](src/core/media.ts), [`src/core/video-reconcile.ts`](src/core/video-reconcile.ts) |
| **4** | **Semantic / Transactional Separation & GiST Concurrency** | Live prices and inventory are strictly excluded from vector embeddings. Two-stage **Hybrid RRF RAG** (vector cosine + Chinese bigram lexical search + metadata hard filtering) runs alongside **dual PostgreSQL GiST exclusion constraints**, `FOR UPDATE` row locks, and `SKIP LOCKED` transactional outbox jobs. | [`src/core/rag/search.ts`](src/core/rag/search.ts), [`src/core/workflow.ts`](src/core/workflow.ts), [`src/core/jobs.ts`](src/core/jobs.ts) |
| **5** | **Multi-Tenant Isolation, Quotas & Architectural Boundaries** | ESLint forbids reverse/cross-vertical imports. Supports marketplace vs. `?p=` private storefront memory isolation, RBAC with cross-tenant denial `AuditLog`, tiered SaaS quotas with 7-day grace degradation, WeChat AES-256-CBC safe mode, and `X-Real-IP`-only atomic rate limiting. | [`eslint.config.mjs`](eslint.config.mjs), [`src/core/provider.ts`](src/core/provider.ts), [`src/core/plan.ts`](src/core/plan.ts) |

---

## Architecture Overview

```mermaid
flowchart TB
  subgraph Client["Unified H5 & Web UI (Next.js 16 / React 19)"]
    U1["/rental (Marketplace & Private Storefront ?p=)"]
    U2["/rental/listings (Overlay Library & AI Compare)"]
    U3["Merchant Console (Orders · Listings · Staff · Reports)"]
    U4["/ (Haircut Booking Reference Vertical)"]
  end

  subgraph API["Next.js Route Handlers"]
    A1["POST /api/chat (NDJSON Streaming)"]
    A2["/api/rental/orders · /blocks · /listings · /media/[id]/play"]
    A3["/api/wechat (QR Routing + AES-256-CBC) · /api/cron/tick"]
  end

  subgraph Core["Scene-Agnostic Core Runtime (src/core)"]
    C1["Agent v2 (Fast-Path · Bounded Loop · Fact-Check · Fallback)"]
    C2["LLM Client (Dual-Tier Qwen · Prompt Cache · AgentTrace)"]
    C3["Hybrid RRF RAG (Vector + Lexical + Grounded Gating)"]
    C4["SaaS Guardrails (Plans · Quotas · Signed CDN · RBAC/Audit)"]
    C5["Workflow Engine (Row Locks) & Outbox Jobs (SKIP LOCKED)"]
  end

  subgraph Plugins["Reference Vertical Plugins (src/scenes)"]
    P1["rental (9 Tools · Dual GiST · Tiered Pricing · Reconciliation)"]
    P2["haircut (7 Tools · Booking Workflow · Reviews)"]
  end

  subgraph Data["PostgreSQL 17 & External Services"]
    DB[("PG 17 (btree_gist · Tenant Isolation · Trace · Quota)")]
    EXT["DashScope Qwen · WeChat · SMS · Aliyun OSS/CDN"]
  end

  U1 & U2 & U4 --> A1
  U2 & U3 --> A2
  A1 --> C1 --> P1 & P2
  P1 --> C3 & C4 & C5
  P2 --> C5
  C1 --> C2
  A2 --> P1
  A3 --> C5 & C4 & EXT
  C3 & C4 & C5 --> DB
  C2 & C5 -.-> EXT
```

---

## Quick Start (Zero Docker Required)

Requires **Node.js 20.19+**. Runs locally with embedded PostgreSQL 17 and deterministic `mock` LLM/SMS modes when no API keys are configured.

```bash
npm install
cp .env.example .env

# Terminal 1: Start embedded PostgreSQL 17 (stored in .local-pg/)
npm run db:local

# Terminal 2: Migrate schema, seed both verticals, and start the dev server
npx prisma migrate deploy
npm run db:seed && npm run db:seed:rental
npm run dev
```

- **Property Viewing & Daily Rental (Flagship):** `http://localhost:3000/rental` (try `?mode=buy`, `?mode=rent`, or `?p=provider-yintan-haian`)
- **Haircut Booking (Reference):** `http://localhost:3000/`
- **Optional — Terminal 3 (Cron Simulation):** `npm run cron:local`

### Verification, Tests & Offline Eval

```bash
LLM_MODE=mock npm test      # 14 automated test suites (matches GitHub Actions CI)
npm run eval:rental         # Offline evaluation suite for the rental vertical
npm run typecheck && npm run lint
```

---

## Deep-Dive Documentation

All detailed architecture specs, pre-launch reviews, SaaS pricing models, and operational checklists live in [`docs/`](docs/) *(Chinese)*:

| Document | Scope |
| :--- | :--- |
| [docs/AGENT_ARCHITECTURE_ASSESSMENT.md](docs/AGENT_ARCHITECTURE_ASSESSMENT.md) | **Single-Agent Architecture Review & 12-Dimension Engineering Scorecard** (7.2 → 8.8 on `main`) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Full technical architecture deep dive (layering, schema, Agent v2, RAG, dual GiST, security, deployment) |
| [docs/RENTAL_VIEWING_AND_TURN_GUARD.md](docs/RENTAL_VIEWING_AND_TURN_GUARD.md) | Unified viewing slot grid, turn reconciliation guardrail, and complete tool summaries |
| [docs/NOTIFICATION_DESIGN.md](docs/NOTIFICATION_DESIGN.md) | Asynchronous multi-channel notification design and business triggers |
| [docs/REPORTS_METRICS.md](docs/REPORTS_METRICS.md) | Merchant analytics & AI-assisted reporting metric definitions |
| [docs/PRE_LAUNCH_ASSESSMENT.md](docs/PRE_LAUNCH_ASSESSMENT.md) | Pre-launch readiness assessment for the rental vertical |
| [docs/v0/ENGINEERING_SCORECARD.md](docs/v0/ENGINEERING_SCORECARD.md) | Commercial launch engineering scorecard & remaining checklist |
| [docs/v0/ENGINEERING_PLAN_AND_QUOTA.md](docs/v0/ENGINEERING_PLAN_AND_QUOTA.md) | Three-tier SaaS plans, quota enforcement, and ops SQL |
| [docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md](docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md) | Aliyun OSS/CDN video traffic protection & local demo video setup |
| [docs/EVALUATION_CROSSCHECK.md](docs/EVALUATION_CROSSCHECK.md) | Architectural review cross-check, risk audit, and scaling notes |
| [docs/BUSINESS_VALUE_PITCH.md](docs/BUSINESS_VALUE_PITCH.md) | Commercial value proposition & SaaS tier positioning |
| [docs/ROADMAP_2027_Q1.md](docs/ROADMAP_2027_Q1.md) | Q1 2027 product readiness & execution roadmap |

---

## About the Author

Architected by **Nan Jiang** — Senior Full-Stack & AI Solutions Architect with 20+ years delivering enterprise platforms for **BASF, Molex, GM, Tesla, and ADP**.

- **Open to:** Senior Full-Stack / Technical Architect, AI Solutions Architect / Forward Deployed Engineer (FDE), and enterprise consulting roles (remote, hybrid, or Shanghai on-site)
- **Contact:** `13120982176@163.com` · GitHub: [@StevenJiang2015](https://github.com/StevenJiang2015) · LinkedIn: `[ADD_LINKEDIN_URL]`
