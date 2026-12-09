---
name: save-decision
description: Record a decision in Elodyne with its reason, who took it, when, and what it affects or replaces. Use when the user or the conversation settles something ("decidimos...", "vamos a usar X en vez de Y", "registra esta decisión", "we agreed to...", "from now on we...").
---

# Save a decision in Elodyne

1. **Was it decided?** A proposal or a maybe is not a decision. If you are not sure, save it
   anyway with `doubt` = your question for the user.
2. **Look for related ones**: `entity_find kind=decision` with the key words.
   - The same decision already exists: update it (`entity_save id=...`) instead of repeating it.
   - It replaces an older one: save the new one with a `replaces` link to the old one, then
     mark the old one `status=superseded`.
3. **Save it** with `entity_save`:
   - `kind=decision`, `project` = the folder you work in
   - `session` and `quote`: this conversation's id and the exact words (8 to 200 characters) where
     it was settled, copied from an earlier message, ideally the user's; the user can jump from the
     decision to that message. Leave `quote` out if you have no exact words.
   - `title`: the decision in one line
   - `summary`: what exactly was decided, in the user's words
   - `fields.rationale`: why; `fields.alternatives`: what was rejected and why
   - `occurred_at`: when it was decided, with the time if known (now, if it was just decided);
     empty if nobody knows — never the date you save it
   - `links`: `decided_by` → the person (`"me"` for the user); `affects` → each component
     (find them with `entity_find kind=component`); `came_from` → the source, when it came
     from a meeting, email or document saved in Elodyne
4. **Confirm** in one line what you saved.
