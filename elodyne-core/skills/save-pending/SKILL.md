---
name: save-pending
description: Save into Elodyne what this conversation settled or left open and is not recorded yet — decisions, open questions, tasks, errors, ideas — so nothing is lost when it ends or is compacted. Use when the user asks what is pending or to keep it ("guarda lo pendiente", "no se pierda nada de esta conversación", "registra lo que quedó abierto", "save what is pending"), or before the conversation ends.
---

# Save what is pending in this conversation

1. **Your session id.** The session-start briefing has a `[THIS CONVERSATION]` line with it.
   Pass it as `session` in every save below, so Elodyne ties each item to this conversation
   (the user sees them in the side panel of the terminal). Without it, still save, and say the
   items are not tied to a conversation.
2. **Go through this conversation** and collect only what the user would be sorry to lose:
   - **Settled** (the user said yes, chose, or agreed): `kind=decision`.
   - **Open** (asked and not answered, or waiting on someone): `kind=question`.
   - **Promised or still to do**: `kind=task`. **Something the user wants to see fulfilled, laid out in
     phases or steps**: `kind=plan`, the steps as a checklist in `content` (`- [ ] step`), and each
     task that belongs to it linked `part_of` the plan.
   - **Something that broke and how it was found**: `kind=error`. **An idea to come back to**:
     `kind=idea`.
   Not routine edits, not what git already records, and nothing you are only guessing: if you
   are not sure what it is, save it with `doubt` = your question for the user.
3. **Look before saving**: `entity_find` with the key words of each item. If it already exists,
   update it (`entity_save id=...`) instead of repeating it.
4. **Save each one** with `entity_save`: `project` = the folder you work in, `session`, a
   one-line `title`, `summary` in the user's words, the reason in `fields.rationale` for
   decisions, and `occurred_at` when it was settled (today if it was just now). A decision
   still being argued is a `question`, not a `decision`. Add `quote`: 8 to 200 characters copied
   exactly from the message where it was said, ideally the user's own words from an earlier
   turn (not what you are writing right now: it may not be in the conversation's copy yet).
   The user can then jump from the item to that message. Leave it out if you have no exact words.
5. **Optionally**, save the conversation's own summary in two or three sentences:
   `entity_save kind=source subtype=conversation project=... session=... summary=...`.
6. **Tell the user** what you saved, one line per item grouped by kind, and what you left out
   and why. Never claim you saved something you did not.
