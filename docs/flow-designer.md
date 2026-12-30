# Flow designer

A flow is designed in one place: open it under **Administration**, **Flows**, and choose one of its
versions (`/xrm/admin/workflow/definitions/{id}/versions/{version}`). The page has the steps you can add on
one side, the drawing in the middle and the settings of the chosen step on the other side. On a phone these
three are shown one at a time, and the flow opens as a list of its steps instead of a drawing.

A published version stays as it is. **Make a new version** starts a draft from it; **Open the draft** leads
to the one that is there already.

## Steps

- **Adding one.** Choose a step on the side, or drag it into the drawing. It goes behind the chosen step, into
  the connection it is dropped on, or behind the dot you pressed last; after you press a dot, only the steps
  that fit there are offered. The steps that your apps bring stand below the others.
- **Setting it up.** Each setting is asked for the way it is meant: a record type and its fields by name, a
  time in minutes, hours or days, a person, a flow or a list from the ones there are. Settings that belong to
  another one appear with it, and go with it.
- **Compare or rule.** A condition either compares one value or follows a rule in the platform's
  [rule language](rule-language.md).
- **What comes in.** Below the settings stands what the step takes and which step gives it. Taking it from
  another step there draws the same connection as in the drawing.
- **Removing one.** The steps before and after it are connected with each other, where that fits.
- **Technical.** Everything a step holds, as JSON, for what has no input of its own.

## Connections

Pull a line from the dot on the right of a step to the dot on the left of the next one, or choose the two dots
one after the other (from the keyboard as well). While you pull, the dots where the line can go are marked; if
it cannot go somewhere, the designer says why. A condition has the ways **Yes** and **No**, an approval
**Approved** and **Rejected**, a wait for a change **It happened** and **Time is up**, and every step has a way
for **When it fails**.

A step hands on what it has: a start by a record change hands on the record, what happened to it and the fields
that changed. A step that changes, assigns, restores or checks a record can take it straight from there.

## Groups, notes and other flows

Choose several steps (Ctrl or Cmd adds one) and **Group** frames them under a name. **Note** adds a note to the
drawing. Neither changes how the flow runs. A step that runs another flow has a button that opens it.

## Before publishing

- **What is wrong** is marked on the step and listed beside the drawing when nothing is chosen. Mistakes keep the
  flow from being published. A missing setting is only a warning, but the step would fail without it.
- **Try it out** goes through the flow with a record of your choice, or with values you type in, and shows what
  each step would do, which way it would take and where it would wait. You decide what is approved on the way.
  Nothing is written or sent.
- **Tests** runs the tests that are kept for the flow and shades the steps none of them reaches. A test is made
  from a run: open the run and choose **Make a test of this run**.
- **Compare with another version** lists the steps, settings and connections that differ.

**Save** keeps the draft, **Publish** saves it and lets new runs follow it. Runs that are under way finish with
the version they started. For a [journey](marketing-journeys.md), publishing first asks what becomes of the
people who are in it.

## From the keyboard

| Keys | What they do |
|---|---|
| Arrow keys, with Alt further | Move what is chosen |
| Delete | Remove what is chosen |
| Ctrl+Z, Ctrl+Y | Undo and redo |
| Ctrl+S | Save |
| Escape | Let go of a line, or choose nothing |

In Arabic the drawing is mirrored, and a flow runs from right to left.

## A run in the drawing

The page of a run (**Flow runs** in Administration) draws the flow as that version had it. Each step is marked by
its state and the way it took is lit; both follow the run while it goes on. Below stand the steps: choosing one shows
each time it ran, how long that took, what went wrong, and what went in and came out, with credentials masked. The
arrows above the drawing go through the run step by step. What was too large for the record of the run, and is kept in
the file storage, is not shown there.
