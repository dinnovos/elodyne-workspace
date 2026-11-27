---
name: review-inbox
description: Go through a project's Elodyne review inbox with the user — the things saved with a doubt — and accept, re-place or dismiss each one. Use when the user asks what is pending review ("qué hay por revisar", "revisemos la bandeja de Elodyne", "review the inbox").
---

# Review the Elodyne inbox

1. `review_list` with `project` = the folder you work in.
2. For each item, show the user: the question, what it is about (`entity_get` when the title is
   not enough), the suggested components, and your recommendation in one line.
3. **Only after the user answers**, resolve it with `review_resolve`:
   - accept as suggested: `action=accept` (the entity and the links you saved it with become confirmed)
   - accept elsewhere: `action=accept` with `components` = the ones the user chose
   - wrong or not needed: `action=dismiss` (the doubtful entity is archived and its links removed)
   The user can also do all this from the "Por revisar" widget, so an item may already be
   resolved when you get to it: that is fine, say so and move on.
   Never resolve an item on your own judgement.
4. When the user corrects the content first (another title, another reason), update it with
   `entity_save id=...` and then accept.
5. At the end, say how many were accepted and dismissed.
