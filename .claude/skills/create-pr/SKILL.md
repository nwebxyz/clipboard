---
name: create-pr
description: Use when the user asks to create a PR, submit changes, or open a pull request. Covers the title, the description and screenshots for UI changes.
user_invocable: true
---

# Create a pull request

Create a PR for the current branch with a concise description, and screenshots when the UI changed.

**Always use the `gh` CLI** to create and manage PRs. Screenshots go up with its `--attach` flag, which needs `gh`
2.99.0 or later (`gh --version`). If it's older, ask the user to upgrade it.

## Process

### 1. Look at the changes

```bash
git fetch origin main
git log origin/main..HEAD --oneline
git diff origin/main...HEAD --stat
```

Understand what changed: a feature, a fix, a refactor, docs. One topic per PR: if the branch holds several, ask the
user whether to split it.

Run what CI runs, and fix what fails before going on:

```bash
.ci/scripts/check.sh
```

### 2. Choose the title

- **If the user mentioned a ticket** (any `<PROJECT_KEY>-<number>`), start the title with `[<ticket>]`:
  `[CB-123] Add the receive card`.
- **If not**, use a type prefix: `feat: …`, `fix: …`, `docs: …`, `chore: …`, `ci: …`.
- Keep it under 70 characters.

### 3. Decide if it needs screenshots

It does when the PR:

- adds a page, pop-up or interactive component;
- changes the layout or look of existing UI (not just a text tweak);
- changes a mockup in `design/`.

If you're not sure, **ask the user**. If it needs none, skip to step 5 and leave out the `--attach` flags and the
"Screenshots" section.

### 4. Take the screenshots

Save them in `.claude/pr-screenshots/`, which git ignores. Never commit a screenshot.

```bash
mkdir -p .claude/pr-screenshots
```

1. Open what changed:
   - **The web app:** start it on a port other than the default, so it doesn't clash with a dev server that's
     already running, and wait until it answers: `yarn workspace @clipboard/web dev --port 5174`.
   - **A mockup:** open the file directly, `file://<repo>/design/home.html`.
2. List the key states: the default view, and the view after each interaction the PR adds.
3. Capture **every state twice** with headless Playwright, even when only one layout changed:
   - desktop, 1280×800;
   - mobile, 390×844.

   Make sure the change is in the picture: scroll to it, or capture the full page.

4. Name each file after what it shows and its view: `receive-waiting-desktop.png`, `receive-waiting-mobile.png`.
5. **Look at every image** before you use it. Retake any that's blank, still loading, or shows something private. If
   one view looks broken, fix the UI before you open the PR.
6. Stop the dev server you started.

### 5. Create the PR

Write the body to `.claude/pr-screenshots/body.md` (create the folder if step 4 was skipped). Refer to each
screenshot by its file name: `gh` uploads the file and rewrites the reference to the uploaded image.

```markdown
## Summary

- <what changed>
- <what changed>

## Screenshots

### <What the screenshots show>

| Desktop                                               | Mobile                                              |
| ----------------------------------------------------- | --------------------------------------------------- |
| ![<alt text>, desktop](./receive-waiting-desktop.png) | ![<alt text>, mobile](./receive-waiting-mobile.png) |

## Test plan

- [ ] <a step someone can follow>

---

<link to the ticket, if there is one>

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

Push, then create the PR with one `--attach` for each screenshot:

```bash
git push -u origin HEAD

gh pr create --title "<title>" \
  --head "$(git branch --show-current)" \
  --body-file .claude/pr-screenshots/body.md \
  --attach .claude/pr-screenshots/receive-waiting-desktop.png \
  --attach .claude/pr-screenshots/receive-waiting-mobile.png
```

Keep `--head`: in a shallow clone (`--depth=1`), `gh` can't see that the branch is pushed and stops without it.

If the PR makes a breaking contract change, see the `proto-breaking-allowed` label in `.ci/CLAUDE.md`.

### 6. Check the result

```bash
gh pr view <number> --json body --jq .body
```

Every image must point at a `https://github.com/user-attachments/…` URL. If one still shows a local path, its upload
failed (`gh` also exits with an error, though the PR exists). Upload it again with `gh pr edit`, not a second
`gh pr create`:

```bash
gh pr edit <number> --body-file .claude/pr-screenshots/body.md \
  --attach .claude/pr-screenshots/receive-waiting-desktop.png \
  --attach .claude/pr-screenshots/receive-waiting-mobile.png
```

Use the same command to change screenshots later. `--body-file` replaces the whole body, so attach every image it
refers to.

Then delete the local copies:

```bash
rm -rf .claude/pr-screenshots
```

## What goes in the body

- **Summary**: short bullets with the main changes. No file lists: the diff shows those.
- **Screenshots**: only for UI changes. One heading for each state, with its desktop and mobile views side by side.
- **Test plan**: checkboxes for what someone should check by hand.
- **Ticket link**: after the `---` at the end, if there is one.
- This repository will be public: no secrets, internal hostnames or internal service names, in the text or the images.
