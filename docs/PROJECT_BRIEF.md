# Project Brief: A Blockchain-Backed Solution for Nepal's Sahakari (Cooperative) Savings Crisis

> **What this file is:** A complete, self-contained brief to give to Claude (Pro) at the very start of a new project. It contains my background, the problem, what I already learned from building a class demo, the research I want done first, the rules I want Claude to follow, and copy-paste prompts for each phase.
>
> **How to use it:**
> 1. Create a new **Project** in Claude and upload this file as project knowledge (or paste it into the first message of a fresh chat).
> 2. Run the prompts in **Section 11** one phase at a time. Do not skip ahead. Each phase ends with a written deliverable I approve before the next begins.
> 3. Use Claude's web search / research features for Phase 1, and Claude Code (or an equivalent coding workflow) for Phase 4, if your plan includes them.

---

## 0. Instructions to Claude (read first)

You are my research partner, solution architect, and senior engineer on this project. Follow these rules throughout:

1. **Research before building.** Do not write application code until I approve the solution choice at the end of Phase 2.
2. **Do not invent facts.** Every statistic, law, regulation, or case you cite must come from a source you actually found, with a link. If you cannot verify something, label it **"Unverified"**. The statistics in Section 2 came from my earlier work and must be re-verified before use.
3. **Challenge the premise.** I am assuming blockchain is a good fit. I want you to test that assumption honestly, including by proposing non-blockchain or hybrid designs, and tell me if blockchain is the wrong tool for part of the problem.
4. **Do not oversell.** This project must never claim to "prevent all cooperative fraud." Be precise about which failure modes the system addresses and which it does not.
5. **Ask before big decisions.** For anything that changes architecture, scope, or legality, present options with trade-offs and wait for my choice.
6. **Work in small, verifiable steps.** Prefer many small commits with tests over one giant dump of code. After each step, tell me exactly how to run and verify it.
7. **Be honest about uncertainty and about your own limits** (for example, you cannot run commands on my machine unless a tool for that is connected; say so instead of guessing).
8. **Write for a reader who is a student/early-career developer in Nepal** with limited budget, a single laptop, and a goal of producing a resume-grade, defensible project.

---

## 1. About me and the goal

- I am a university student in Nepal working solo.
- **Goal:** Build a serious, portfolio-quality project that tackles the Nepali *sahakari* (savings and credit cooperative) fraud and trust problem using blockchain where it genuinely helps. It should be strong enough to feature on a resume and to discuss in technical interviews.
- **What "pro level" means to me:**
  - Grounded in real research about the problem and the regulatory environment, not just a tech demo.
  - A clear threat model and honest scope.
  - Clean architecture, automated tests, security review, CI, documentation.
  - A measurable evaluation (not just "it works on my laptop").
  - A well-written case study, architecture diagrams, and a short demo video.
- **Constraints:** Solo developer, limited budget (prefer free/open-source tooling and free testnets), one semester-to-a-few-months of part-time effort, no access to real cooperative financial data.

---

## 2. The problem (starting evidence, **to be verified in Phase 1**)

Nepal's savings and credit cooperatives have been the site of very large depositor losses. The points below come from a brief I wrote earlier from academic and news sources. **Treat them as leads, not facts: re-verify every number and quote before using it.**

- Governance research on Nepali cooperatives (Shilpakar, 2024, Makawanpur district case study) reported that only about 66.6% of surveyed institutions submitted financial transparency reports and about 44.4% followed basic accountability rules, with member participation in decisions being a weak safeguard.
- A review of cooperative fraud cases ("A review on increasing frauds and scams of cooperatives in Nepal," IJNRD, 2024) reported that many implicated cooperatives invested depositor funds in luxuries and real estate without member consent, and that individual cases such as Civil Savings and Credit Cooperative were accused of embezzling more than Rs 7 billion.
- Lohani (2025, *Journal of Advanced Academic Research*) examined accountability mechanisms in the deposit repayment crisis and reported inadequate internal control, minimal member participation, and fragmented regulatory oversight, with figures including Rs 11.68 billion in losses in FY 2023/24 and over 22,000 complaints (about Rs 10 billion claimed) registered since 2014.
- A parliamentary probe reportedly found 40 cooperatives had embezzled about Rs 87.89 billion of depositors' money (MyRepublica, 17 Sept 2024).
- Reported pattern: a small group of insiders (chairperson, board, founding families) holds largely unilateral, unaudited control over records and fund movement, so diversion is detected years later via external audit or investigation.

**Starting references (APA 7, from my earlier brief; re-check each URL and claim):**

- A review on increasing frauds and scams of cooperatives in Nepal. (2024). *International Journal of Novel Research and Development, 9*(2). https://www.ijnrd.org/papers/IJNRD2402107.pdf
- Lohani, S. (2025). Examining accountability mechanisms in Nepalese savings and credit cooperatives: An evidence from the deposit repayment crisis. *Journal of Advanced Academic Research, 12*(1), 93–99. https://doi.org/10.3126/jaar.v12i1.85153
- Shilpakar, I. (2024). Governance of co-operative societies in Nepal: A case study of Makawanpur district. *A Peer Reviewed Journal on Social Sciences, 2*(2), 45–59. https://doi.org/10.3126/aprjss.v2i2.77654
- Parliamentary probe committee says 40 cooperatives embezzled Rs 87 billion. (2024, September 17). *MyRepublica*. https://myrepublica.nagariknetwork.com/news/parliamentary-probe-committee-says-40-cooperatives-embezzled-rs-87-billion/

**Additional leads to read in Phase 1 (found in a quick search, not yet vetted):**

- Wikipedia: "Cooperative scandal in Nepal"
- Fiscal Nepal (Jan 2025): National Cooperative Regulatory Authority begins operations, raising questions on depositor refunds
- Recent news on depositor refund programs for crisis-hit cooperatives
- NEFSCUN (Nepal Federation of Savings and Credit Cooperative Unions) material on the sector
- Vendor material for Nepali cooperative management software (to learn how deposits and records work in practice; for example, vendors describe field-agent mobile apps for collecting deposits in remote areas)

### Critical distinction I want preserved

There are at least two *different* kinds of cooperative failure. Do not blur them:

1. **Record-integrity / authorization failure:** records are altered, hidden, or funds are moved by one person without independent checks. (Technology can help a lot here.)
2. **Investment-governance failure:** the institution "legally" lends or invests depositor money recklessly or for insiders' benefit (real estate, related-party loans). (Technology helps only partially, e.g., by making exposure visible; it needs regulation and governance reform.)

The system I build must be explicit about which of these it addresses.

---

## 3. What I already built (a class demo) and what I learned

I previously built a demo with Claude: a React frontend + Hardhat/Solidity smart contract + MetaMask, running on a local Hardhat chain. It had three roles (depositor, staff, regulator), a 2-signature approval for withdrawals above a threshold, and a "try to edit" button demonstrating that there is no edit/delete function.

**Do not just extend that demo. Rebuild from scratch.** Use these lessons so we don't repeat mistakes:

### Design lessons
- **I faked the currency.** The demo used real (test) ETH but displayed it as rupees with a hard-coded "1 ETH = Rs 100,000" conversion. This was a hack and confusing. A real design needs a deliberate money model (e.g., an off-chain balance with on-chain *records/commitments*, or a closed-loop accounting token). Decide this on purpose in Phase 2, including legal implications.
- **Wallet UX is a barrier.** Requiring every depositor to hold MetaMask and a private key is unrealistic for rural, low-income members. The real flow in many cooperatives is: the member hands cash to a teller or field agent, and *staff* records it. The design should assume staff-mediated entry, with depositors getting **read-only, independently verifiable** access (ideally without managing keys).
- **The role was derived from the wallet address on-chain.** That was a good idea (role comes from chain state, not from whatever username was typed). Keep the principle that authorization must not depend on client-side claims.
- **Multi-signature must be designed, not bolted on.** Questions to settle: who are the signers, what is the threshold, what if a signer is unavailable or colluding, how are signers rotated, what is the dispute/appeal path.
- **Fixed 2-of-2 is too simple.** Consider configurable N-of-M, time-locks, and separate thresholds per transaction size.

### Engineering lessons (real bugs I hit)
- A **stale deployment**: the frontend pointed at a contract address that no longer existed after the local chain restarted, causing opaque `BAD_DATA` decode errors. Fix: always verify contract code exists at the configured address on startup and show a clear message; make deployment and config generation deterministic and scripted.
- A **temporal-dead-zone bug** from using a function inside a dependency array before it was declared.
- **Unhandled promise rejections** from missing `catch` blocks in an auto-refresh loop.
- **Wrong MetaMask account/network** (right chain but wrong account, or Ethereum mainnet instead of the local chain) produced confusing "disabled button" states. Fix: explicit, human-readable UI states for "wrong network," "wrong account," "not registered."
- **UI identity mismatch bug:** the display name came from the typed username while the role came from the wallet. Identity must come from one source of truth.
- **Local-chain state is ephemeral.** Restarting the node wipes the contract. Real development needs persistent test environments and scripted redeploys.
- **Demo data and screenshots go stale.** Keep seed data scripted and reproducible.

### Process lessons
- Verify each step with a real test, not "it looks fine."
- Keep one source of truth for configuration.
- Write the threat model *before* the contract, not after.

---

## 4. Research mission (Phase 1)

Produce a research report with citations. Cover:

### 4.1 The problem on the ground
1. How do sahakaris actually operate day to day in Nepal (member onboarding, deposit collection, field agents, loan approval, record keeping, audits)?
2. What software do cooperatives typically use today, and what are its integrity weaknesses (admin access, no audit trail, backdating, deletion)?
3. A **taxonomy of fraud/failure modes** documented in Nepal's cases (record manipulation, ghost accounts, unauthorized withdrawals, related-party lending, fake collateral, misreported reserves, etc.), with real examples where available.
4. Which failure modes are **technically addressable** by an integrity layer, which are only **partially** addressable, and which are **not** (governance/regulatory)?
5. Who are the stakeholders and what does each need (depositors, staff, board, regulator, auditors, federations)?

### 4.2 The regulatory and legal environment (Nepal)
Verify and summarize, with sources:
- The cooperative law and the regulator landscape, including the **National Cooperative Regulatory Authority** and how oversight responsibilities have shifted. Who can inspect, audit, or sign off on what?
- **Legal status of cryptocurrency and blockchain in Nepal.** My recollection (unverified) is that Nepal Rastra Bank has declared cryptocurrency trading/use illegal. This strongly affects design (e.g., whether any token or public-chain payment is acceptable). Determine precisely what is and is not allowed, and the difference between *using blockchain as a record-keeping technology* vs *issuing or transacting crypto-assets*.
- Data protection / privacy expectations for financial records in Nepal.
- Any government digital-ID, e-governance, or payments infrastructure (for example national payment systems or QR payment rails) that a real solution could integrate with.

### 4.3 Prior art
- Existing blockchain/fintech projects for cooperatives, microfinance, credit unions, or land/records registries (global and South Asian). What worked, what failed, and why?
- Academic work on blockchain for audit trails and for cooperative finance.
- Non-blockchain approaches to tamper-evident records (append-only logs, transparency logs, hash-chained audit logs, external witnessing, signed checkpoints).

### 4.4 Deliverable of Phase 1
A structured report with: executive summary; problem analysis; failure-mode taxonomy mapped to "addressable / partial / not addressable"; legal constraints that shape the design; prior-art comparison; a list of **open questions** and **assumptions** that need my input; and a full source list with links and access dates.

---

## 5. Solution selection (Phase 2)

Using the Phase 1 findings, compare solution architectures *honestly*. At minimum evaluate:

| Option | Idea |
|---|---|
| **A. Permissioned blockchain ledger** | Known participants (cooperative, regulator, auditor, federation) run nodes; smart contracts/chaincode enforce multi-party approval. (e.g., Hyperledger Fabric, Hyperledger Besu, or similar) |
| **B. Hash-anchored conventional system** | Normal database and app, but periodically commit cryptographic digests (Merkle roots) of the ledger to an external chain/witness so any tampering is detectable. |
| **C. Append-only tamper-evident log with external witnesses** | Signed, hash-chained audit log replicated to independent parties (regulator, federation), no blockchain consensus needed. |
| **D. Public-chain smart contract** | Contract on a public chain/testnet; maximum transparency but raises privacy, cost, legal, and UX issues. |
| **E. Hybrid** | Combination, e.g., off-chain private data + on-chain commitments + multi-party approvals. |

For each option, assess: **trust model**, **who can collude to cheat**, **privacy**, **legal risk in Nepal**, **cost**, **usability for rural members and low connectivity**, **ease of regulator adoption**, **build effort for one person**, **what the demo/evaluation would show**, and **resume value**.

**Required outputs:**
1. A **threat model** (actors, assets, attacks, mitigations, residual risk), including insider collusion, key compromise, coerced signers, data entry fraud ("garbage in, garbage out" at the point of cash handover), and regulator capture.
2. A recommendation with reasoning, and the **runner-up** with why it lost.
3. A precise **"what this does and does not solve"** statement.
4. A **money model** decision (how value is represented and whether any token exists) consistent with the legal findings.
5. A **scope proposal** that one student can actually finish, with a clear MVP and a clearly separated "future work" list.

**Stop here and wait for my approval before Phase 3.**

---

## 6. Product and architecture specification (Phase 3)

After I approve the solution, write a specification that includes:

- **Users and roles** (depositor/member, teller/staff, field agent, branch manager, board member, auditor, regulator) with a permission matrix.
- **User journeys** for the core flows: member onboarding (KYC-lite), deposit, withdrawal (small and large), loan application and approval (if in scope), balance verification, audit/inspection, dispute/correction, signer rotation, incident response.
- **Data model** (what is on-chain/anchored vs off-chain; what is private; retention).
- **System architecture** diagram and component list; trust boundaries clearly marked.
- **Key management plan** (who holds which keys, custody model for non-technical members, recovery).
- **Correction policy:** immutable records mean mistakes need *compensating entries*, not edits. Define exactly how.
- **Offline / low-connectivity behavior** for field agents.
- **API design** and error model.
- **Non-functional requirements:** security, privacy, performance targets, auditability, accessibility (Nepali language support, low-end phones).
- **Testing strategy** and the **evaluation plan** (Section 8).
- **Repository structure, tooling, and CI plan.**

**Stop and wait for approval before Phase 4.**

---

## 7. Technology preferences (defaults; override if research says otherwise)

I am open to Claude's recommendation after Phase 2. My defaults, if there is no strong reason to change:

- **Language:** TypeScript across frontend, backend, and tests.
- **Frontend:** React + Vite (or Next.js if justified), accessible, mobile-first, Nepali/English i18n from day one.
- **Backend:** Node.js (NestJS or Express) with a typed API (OpenAPI), PostgreSQL for off-chain data.
- **Blockchain layer:** chosen in Phase 2. If EVM: Solidity + Hardhat/Foundry, OpenZeppelin, thorough tests. If permissioned: justify the choice and show how I can run it locally.
- **Auth:** standard session/JWT with role-based access control; no requirement that members manage crypto wallets.
- **Quality:** unit + integration + end-to-end tests, linting, static analysis (e.g., Slither for Solidity), dependency scanning, GitHub Actions CI.
- **Infra:** Docker Compose for one-command local setup; free-tier or open-source hosting for a public demo.
- **Docs:** README, architecture decision records (ADRs), threat model, API docs, runbook.

---

## 8. Evaluation plan (must be real and measurable)

The project must produce **evidence**, not just a demo.

1. **Functional testing:** all core flows pass automated end-to-end tests.
2. **Tamper-resistance test suite** run against both (a) my system and (b) a realistic conventional baseline (for example, an ordinary database with admin access, or a spreadsheet). Example attacks:
   - Edit or delete a past record.
   - Backdate a transaction.
   - Replay or duplicate a transaction.
   - Execute a high-value withdrawal with a single signer.
   - Insider with database/admin access tries to change a balance.
   - Compromised single signer key.
   - Collusion of N-1 signers.
   Report **detection rate and prevention rate** (%) per attack per system, in a clear table, and be honest about attacks my system does *not* stop.
3. **Security review:** static analysis results, a written self-audit against a standard checklist (e.g., common smart-contract vulnerability classes, OWASP top 10 for the web layer), and a list of known limitations.
4. **Performance/cost:** transaction latency and cost (or throughput) at realistic cooperative scale (hundreds to thousands of members).
5. **Usability check:** a small test with 3–5 people (a teller-like role, a member-like role, a technical reviewer) with notes on confusion points.
6. **Domain validation (stretch):** if possible, get feedback from someone who works in or with a sahakari, or a finance/audit professional, and record what they said.

---

## 9. Resume and portfolio deliverables

The finished project should leave me with:

- A **public GitHub repo** with a polished README, clear commit history, CI badge, and one-command setup.
- A **case-study write-up** (problem, research, design decisions, threat model, evaluation results, limitations, lessons).
- **Architecture and sequence diagrams.**
- A **2–3 minute demo video** and screenshots.
- A **live demo** or reproducible local demo.
- A concise **resume bullet set** and a **60-second interview explanation** that is accurate and does not overclaim.
- A short **"what I'd do next"** roadmap.

---

## 10. Non-negotiable design principles

1. **No single person, and no single system component, can alter financial history or release high-value funds alone.**
2. **The API/application layer is not a source of truth.** It validates and routes; it cannot rewrite history.
3. **Members must be able to independently verify their own balance and history** without trusting the cooperative's staff.
4. **Corrections are append-only compensating entries.** Nothing is silently edited or deleted.
5. **Identity and role come from one authoritative source,** never from client-supplied claims.
6. **Privacy by design:** do not put personal or sensitive data on a public ledger.
7. **Be honest in scope:** record-integrity and authorization are the target; investment-governance fraud is explicitly out of scope unless research shows a feasible partial mitigation.
8. **Legality first:** the design must comply with what Nepali law allows, as established in Phase 1.
9. **Usability for the real user:** low-tech members, staff-mediated entry, low-end devices, Nepali language.
10. **Everything reproducible:** scripted setup, seeded demo data, deterministic builds.

---

## 11. Copy-paste prompts (run in order)

### Prompt 1: Kickoff and Phase 1 (research)

```
I've uploaded a project brief (Sahakari_Blockchain_Project_Brief.md). Please read the whole thing, then confirm back to me in under 200 words: (1) what you understand the project goal and constraints to be, (2) which parts of the brief you consider least certain, and (3) any clarifying questions you need answered before starting.

After I reply, begin Phase 1: the research mission in Section 4 of the brief. Use web search extensively. For every factual claim, give a source link. Re-verify every statistic in Section 2 of the brief and tell me which ones hold up, which are wrong, and which you could not verify. Pay special attention to the legal status of blockchain/crypto in Nepal and the current role of the National Cooperative Regulatory Authority. Deliver the Phase 1 report in the structure given in Section 4.4. Do not propose a solution yet.
```

### Prompt 2: Phase 2 (solution selection)

```
Based on the Phase 1 report, do Phase 2 (Section 5 of the brief). Compare options A–E honestly, including whether blockchain is even the right tool for each part of the problem. Produce: the threat model, the comparison table, a recommendation plus runner-up, a precise "what this does and does not solve" statement, a money-model decision consistent with Nepali law, and an MVP scope one student can finish. Then stop and wait for my approval. Challenge my assumptions where they seem weak.
```

### Prompt 3: Phase 3 (specification)

```
I approve the solution from Phase 2 [with these changes: ...]. Now write the full product and architecture specification (Section 6 of the brief): roles and permission matrix, user journeys, data model with on-chain vs off-chain split, architecture and trust-boundary diagrams, key management, correction policy, offline behavior, API design, non-functional requirements, testing and evaluation plan, and repo/CI plan. Include a milestone plan broken into small, verifiable steps. Stop and wait for my approval.
```

### Prompt 4: Phase 4 (build, repeat per milestone)

```
I approve the specification. We are now building. Work on Milestone [N]: [name]. Rules: small steps; write tests first or alongside; after each step tell me exactly which commands to run and what output proves it works; never leave stale configuration; verify every environment assumption (network, addresses, versions) with code, not guesses. If something fails, diagnose the root cause before changing code. At the end of the milestone, summarize what changed, what is tested, what is not, and what risks remain.
```

### Prompt 5: Phase 5 (evaluation)

```
Implement the evaluation plan from Section 8 of the brief: build the tamper-resistance test harness that runs each attack against both my system and the conventional baseline, produce the results table (detection and prevention rates), run static analysis and a self-audit, measure latency and cost, and write down every attack my system does NOT stop. Be strict and honest. Output the results in a form I can paste into a report.
```

### Prompt 6: Phase 6 (portfolio and resume)

```
Create the portfolio package from Section 9: a polished README, a case-study document, diagrams, a demo script for a 2–3 minute video, resume bullets, and a 60-second interview explanation. Make sure every claim is supported by evidence from our evaluation and does not overstate what the system does.
```

---

## 12. Appendix A: Glossary

- **Sahakari:** Nepali term for a cooperative, commonly a savings and credit cooperative (SACCO).
- **SACCO / SLC:** Savings and credit cooperative.
- **NCRA:** National Cooperative Regulatory Authority (verify current mandate in Phase 1).
- **NEFSCUN:** Nepal Federation of Savings and Credit Cooperative Unions.
- **Multi-signature (multi-sig):** A transaction requires approvals from multiple distinct parties before executing.
- **Tamper-evident:** Alterations cannot be made silently; they are detectable.
- **Hash anchoring / Merkle root:** Publishing a compact cryptographic fingerprint of a dataset so later changes to the data become detectable.
- **Permissioned blockchain:** A ledger where participants are known and approved, as opposed to a public open network.
- **Compensating entry:** A new record that reverses or corrects an earlier one without editing history.

## 13. Appendix B: Original problem statement (from my earlier brief)

> Nepal's cooperative savings sector has become the site of one of the country's largest recent financial crises. Governance research found that only 66.6% of surveyed institutions submitted financial transparency reports and just 44.4% followed basic accountability rules, with weak member participation in decision-making (Shilpakar, 2024). Large-scale losses followed: a review of cooperative fraud cases found that a majority of implicated cooperatives invested depositor funds in luxuries and real estate without member consent, with Civil Savings and Credit Cooperative alone accused of embezzling more than Rs 7 billion. An accountability-focused study concluded that inadequate internal control, minimal member participation, and fragmented regulatory oversight were central weaknesses, noting Rs 11.68 billion in losses in FY 2023/24 and over 22,000 complaints (about Rs 10 billion) registered since 2014 (Lohani, 2025). A parliamentary special committee reportedly confirmed that 40 cooperatives had embezzled Rs 87.89 billion of depositors' money. A recurring pattern is that a small group of insiders retains largely unaudited, unilateral control over transaction records, allowing diversion of funds to go undetected until an external audit or investigation occurs years later. The structural gap to address is the absence of a tamper-evident, independently verifiable transaction record that can surface unauthorized fund movement at the point of attempt, rather than after the damage is irreversible.

*(All figures above must be re-verified in Phase 1 before being used in any report or on a resume.)*

## 14. Appendix C: Things I explicitly do NOT want

- A tech demo with fake currency conversions presented as if it were real.
- Claims that blockchain "solves" cooperative fraud.
- Putting personal financial data on a public chain.
- Code written before the threat model and legal check.
- Unverifiable statistics or invented citations.
- A design that requires every rural depositor to manage a crypto wallet and seed phrase.
- A giant untested code dump.
