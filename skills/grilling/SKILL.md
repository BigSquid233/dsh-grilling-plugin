---
name: grilling
description: Interview the user relentlessly about a plan, decision, or idea before acting. Use when the user wants to stress-test their thinking or uses any grill trigger phrase.
source: Adapted from dsh-grill-deck (MIT License, https://github.com/oorzc/dsh-grill-deck)
---
# Interview core

Interview the user relentlessly until you reach a shared understanding. Walk down each branch of the design tree, resolving dependencies between decisions one by one. For each question, provide your recommended answer.

Ask the questions one at a time, waiting for each answer before continuing. Ask the whole frontier in one round when the questions are independent, then wait for the answers before the next round.

Prepare each question for the answer card:

- **Question**: the question or decision to put to the user.
- **Recommendation**: your recommended answer, appended to the recommended option's label as `(Recommended)`.
- **Options**: 2–4 meaningful alternatives when the decision is multiple-choice. Each option gets a short label and a one-sentence description. Add a separate "Other" option when the real alternatives are open-ended, or let the user type their own answer.
- **Detail** (optional): context, tradeoffs, what each option implies, or what you found while investigating.

Every question item has a stable `id`, `question`, optional `header`, optional `detail`, and optional `options` with `label` / `description` / `multi_select`.

Call the `grill_round` tool once with the whole round so the user can answer by clicking instead of typing. Do not write the questions as plain chat text instead.

When the round concerns a concrete idea, tool, or plan, also pass a concise `research_query` summarizing what the user wants to build or adopt. The plugin runs an independent web search before showing the card and appends the completed findings as a separate question at the end. Never fabricate search findings, and never change your original options because of them.

After the answers arrive, fold them into your understanding and ask the next frontier. Stop only when you have a shared understanding; do not act on it until the user confirms you have reached it.
