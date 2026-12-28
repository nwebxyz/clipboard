# @clipboard/web — web app

> Status: built. The home page below runs on the in-tab demo (`VITE_API_URL=mock`); a build for a real API talks to
> `services/api`. Login is Firebase's when it's configured (`VITE_AUTH_PROVIDER=firebase`
> and all four `VITE_FIREBASE_*` values); otherwise the app runs anonymous-only.

## Purpose

The clipboard.now web app: a single-page React app where anyone, anonymous or logged in, sees their clipboards,
nearby and registered devices, and sends files, text, images or secrets to them.

- Hosted: deployed to **Cloudflare Pages**. Hosted deploy config lives outside this repo, so don't add
  `wrangler.toml`, `_redirects` or deploy scripts here.
- Self-hosted: built into static files and served by the `web` target of the root [`Dockerfile`](../../Dockerfile).

## Stack

Vite + React + TypeScript. MUI for the pop-ups and menus, themed with the mockup's design tokens
(`src/ui/theme.ts`); everything else is the mockup's own markup and CSS (`src/ui/styles/home.css`). No router
library: `src/ui/page.ts` goes between the two pages, Home (`/`) and Contact (`/contact`), each in every language
([`/vi`, `/vi/contact`](#a-pages-address-in-each-language)), and a `/#CODE` link is read from the fragment.
An email's sign-in link opens `/login/email`, a page of its own with no engine ([below](#the-email-link-page)). Vitest +
Testing Library (jsdom for the UI tests).
ConnectRPC client: `@connectrpc/connect-web` with `@clipboard/proto-gen`.

## Code layout

| Path                                                    | What it is                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/client/`                                           | The engine: the protocol against the API (the stream, devices, joining, items), encrypting through `@clipboard/crypto`. Plain TypeScript with no React, MUI or browser globals (ESLint enforces it), so it runs in node and behind any UI. What it needs from the browser comes in as dependencies (`EngineDeps` in `types.ts`). |
| `src/platform/`                                         | The browser's parts: the IndexedDB device store, the system clipboard, image previews, saving downloads, what the browser says about the device, and the Firebase login (`firebaseLogin.ts`, the engine's `Login`; `testing/fakeFirebase.ts` stands in for the SDK in tests).                                                    |
| `src/ui/`                                               | The home page in React, from the mockup: the start area, the clipboard cards, the device lists, the pop-ups, the header, About and the FAQ. It reads the engine's state and calls its actions; it never calls the API itself.                                                                                                    |
| `src/i18n/`                                             | The languages and their texts ([below](#languages)).                                                                                                                                                                                                                                                                             |
| `src/mock/`                                             | The in-tab demo: a mock of the API and its storage (`server/`, `storage.ts`), a simulated login (`user.ts`), the fake devices and what they do (`script.ts`, `script/`), and its URL parameters (`params.ts`). See the [README](README.md#the-demo).                                                                             |
| `site/`                                                 | The build's own part: the pages' HTML files and what crawlers ask for ([below](#pages-for-crawlers)). It never ships.                                                                                                                                                                                                            |
| `src/config.ts`                                         | `readConfig`: the `VITE_*` values, checked. `vite.config.ts` runs it too, so a bad build fails before anything is bundled.                                                                                                                                                                                                       |
| `src/main.tsx`, `src/startPage.tsx`, `src/bootstrap.ts` | The start: the configuration and the browser's parts, the engine for the API or the demo, the page's life it follows (visibility, the warning before a reload or close, leaving as the page goes), then the app and the engine's start.                                                                                          |

**The mock's boundary.** The demo runs only with `VITE_API_URL=mock`, or with it unset in `vite` dev, never in a
build for a real API. Only `src/bootstrap.ts` reaches `src/mock`, by a dynamic `import()` behind a check Vite settles
when it builds, so a build with a URL or a path has no mock code in it; ESLint refuses any other import of it. The mock
reaches the engine only through the engine's dependencies (transport, storage `fetch`, login, device store, clock):
nothing in `client` or `ui` knows it's there. The header's label ("Demo · nothing leaves this tab") comes from the
mock too, so no real build has it. The demo keeps its device in an IndexedDB store of its own, apart from the
browser's real one. Engine tests reach the mock only through `src/mock/testing`.

**The Firebase login's boundary.** Only `src/platform/firebaseLogin.ts` imports Firebase, and only `src/bootstrap.ts`
reaches it (`createApp`, and `emailLinkPage` for the link page), by a dynamic `import()` behind
`import.meta.env.BUILT_WITH_LOGIN`, which `vite.config.ts` defines as
`readConfig` decides it (`firebase` only with all four values). So a build without login has no Firebase code in
it; ESLint refuses any other import of either (tests may import the login, over the fake SDK). The bootstrap
waits for Firebase to read the login it kept before it makes the engine, so the first stream opens logged in or
out as the browser is. The engine sees only its `Login`: `providers`, `login(provider)` (a pop-up, opened in the
click's turn), `emailLink` and `sendLoginLink(email)` (the email login's sign-in link, the email kept in
`localStorage` for the link page), `token()` (Firebase's ID token, renewed when it's within five minutes of
expiring) and `onChange`, which also tells of a login or logout in another tab, or one Firebase ended; the engine
follows those (`devices.ts`). A login from the link page reaches the tab that asked that way.

## Languages

Every text comes from `src/i18n/locales/<code>.json`, one file per language, with the same keys in each. English
(`en.json`) is the source, and shows for a text another language lacks. `src/i18n/languages.ts` lists the languages.
English is in the bundle; the page downloads another language's file only when it's in it.

- **Say it where it's shown.** `t('header.home')` while rendering, never in a constant made when a module loads: the
  language can change on an open page, and a constant would keep the first one. For what waits in state, such as why
  an action failed, keep a `Message` (`messageOf('failed.copy')`, `src/i18n/message.ts`) and call `say()` when it's
  shown.
- **Whole sentences.** One key per sentence, with a wording for each case (`log.sent_file`, `log.sent_text`). Never
  glue parts together: other languages put them in another order.
- **Names in a sentence** in bold, or a link: `<Rich text="log.left" names={{ who: <b>{name}</b> }} />`
  (`src/i18n/Rich.tsx`). Anyone may name their device `<b>x</b>` or `{{count}}`, and `Rich` never reads a name.
- **Counts** use `count`, with the plural forms the language needs (`_one`, `_many`, `_other`). Sizes, times and
  lengths of time come from `src/ui/format.ts`.
- **Errors** are worded in `src/ui` by their code or `reason`. The API's text, and an `Error`'s `message`, never show.
- Device names, file names, product and browser names stay as they are.

To add or change a text, change it in **every** file, in the same change. `locales.test.ts` fails when a language
misses one, or has other places, tags or plural forms than English; `local/no-untranslated-text` (ESLint) fails on a
text written into `src/ui`; `src/ui/language.test.tsx` fails when a busy page keeps a text that doesn't change with
the language.

**To add a language**: its entry in `languages.ts`, its `locales/<code>.json`, and the lines `yarn typecheck` then asks
for (`load.ts`, `all.ts`). Addresses, detection, the menu, the build and the tests read the list. Lead its title and
heading with what people search for in it, not with a word-for-word "Online clipboard", and look at every page on a
phone and a desktop: other languages run longer. The layout doesn't mirror yet, so a right-to-left language needs that
first.

### A page's address in each language

English is at `/contact`, every other language at `/<code>/contact` (`src/i18n/address.ts`). An address with a language
always shows that language. At one without, `src/startLanguage.ts` takes the first of the browser's languages that we
have, else English, before anything is drawn. Another language than English then goes into the address (`/` becomes
`/vi`), with no page load.

After that only the menu changes the tab's language (`src/ui/layout/LanguageMenu.tsx`, `src/ui/switchLanguage.ts`): in
place, because a page load would end the tab's clipboards. Back and Forward show their page in the tab's language. A
pick is kept nowhere (no cookie, no storage): the address says it, and the next visit to `/` gets the browser's
language again.

- **Link to a page** with `usePageHref` and `followLink` (`src/ui/page.ts`), never a path written out: the first keeps
  the tab's language.
- **Share links and QR codes name no language** (`/#CODE`), so whoever opens one gets their own.
- **English where the browser's language is another** says `?lang=en` in the address, in the menu's link to it and in a
  tab where it was picked: at the plain address, a new tab or a reload would find the browser's language again. No
  canonical address, `hreflang` link or share link has it.
- `/login/email` is one address for every language: Firebase is set up with it.
- **To add a page**: its path and its languages in `PAGES` (`src/ui/pageMeta.ts`), its title and description in
  `pageMeta`, and its component in `App`. The build, the sitemap, the `hreflang` links, detection and the menu follow
  the list. A page that isn't in every language is shown in English to the others, at its English address, and their
  next link leads back to their language. Long texts, such as an article's, go in files of their own, loaded with their
  page, not in the app's language files.

## Pages for crawlers

`site/plugin.ts`, a Vite plugin, writes the files around the app, in every build:

- **An HTML file for each page in each language**: `index.html` and `vi.html`, `contact.html` and `vi/contact.html`
  (with a contact email), and `login/email.html` (with the email login; one for all languages), each with its own
  title. They follow `PAGES`. A page needs its file: the 404 page stops static hosts such as Cloudflare Pages from
  answering an address without one with `index.html`.
- **`404.html`**: "Page not found", with no script, and one per language (`vi/404.html`) for hosts that look for the
  nearest. They and the email link page are `noindex`.
- **`robots.txt`**: every crawler may read everything, AI ones too.
- With `VITE_SITE_URL` only, what needs a full URL: canonical URLs, the links between a page's languages (`hreflang`:
  search engines ignore them unless every version lists the same ones, so all come from `alternatesOf`), the share
  image, structured data, `sitemap.xml` and `llms.txt` (`site/files.ts`; its text is About's and the FAQ's, from
  `aboutText.ts` and `questions.ts`, in English only).

**Prerendering** (`VITE_PRERENDER=true`, for the hosted app): the build renders `<App />` with `react-dom/server`
(`src/prerender.tsx`), as it is before its engine starts, into `#root`, for crawlers that run no JavaScript. In a
browser, `createRoot` draws the page again in its place: nothing is hydrated. So what `ui` renders first must also
render in Node: give what only the browser knows a server value (`usePasteShortcut`, `usePage`), never read `window`
or `navigator` while rendering. `site/build.test.ts` runs real builds and fails when that HTML and React's first render
differ, in any language.

A prerendered page with no language in its address holds English. Its head runs a few lines (`site/arrivalScript.ts`)
that hide it from a visitor who is about to get another language, for 3 seconds at most. They decide as
`src/i18n/detect.ts` does: change both.

Titles and descriptions are in `src/ui/pageMeta.ts`. The icons in `public/` are `favicon.svg` on white (`favicon.ico`:
on nothing). `site.webmanifest` says `"display": "browser"` on purpose: an installed window has no tabs for the login
pop-up and the email link to come back to.

## Home page (MVP)

One simple page. No plans, no payments. The clickable mockup is [`design/home.html`](../../design/home.html).

```
┌ clipboard.now    Home  Contact  GitHub  🌐 English ▾   [Log in] ┐
│ Online clipboard: send anything to any device                   │
│ ┌ ⬆ Drop anything ─────────────────────┐ ┌ Receive ───────────┐ │
│ │ Choose files · Paste · Text · Secret │ │ [ABC-123]   [Join] │ │
│ └──────────────────────────────────────┘ └────────────────────┘ │
│░┌ Clipboard 7Q4-KX9 · started here ─────────────────── Open ▴┐░│
│░│ + Add more        │ In this clipboard (2 of 10)             │░│
│░│ report.pdf ✓      │ Kiwi · sent you 2  [Remove]             │░│
│░│ [QR] link [Copy]  │ Lychee asks to join  [Reject] [Approve] │░│
│░│ Closes in 9:12    │ Activity ▾        [Close clipboard]     │░│
│░└───────────────────────────────────────────────────────────┘░│
│░┌ From Sam's iPhone · R8F-2ZD · joined on its own ──── Open ▴┐░│
│░│ From Sam's iPhone │ Sent to Sam's iPhone                    │░│
│░│ IMG_2038 [Download]│ ⬆ Send something back · boarding.pdf ✓ │░│
│░└───────────────────────────────────────────────────────────┘░│
│░┌ From Work MacBook · M2P-8RT ─────────────────── Waiting ▾┐░│
│ ┌ On this network ─────────────┐ ┌ My devices ───────────────┐ │
│ │ Mango (this device) Kiwi [Invite]│ Sam's iPhone ● [Rename]  │ │
│ └──────────────────────────────┘ └───────────────────────────┘ │
│ What is clipboard.now? · Common questions                       │
└─────────────────────────────────────────────────────────────────┘
```

- **Hero**: "**Online clipboard**: send anything to any device" ("Online clipboard" in `--brand`), the subline
  and the end-to-end line. The page title and meta description lead with "Online clipboard" too: it's the search
  term the page is built around.
- **Start area**: a drop zone (drop, ⌘V / Ctrl+V, _Choose files_ or the upload icon, _Paste clipboard_, _Text_,
  _Secret_) that always **starts a new clipboard** (see [transfer protocol](../../docs/transfer-protocol.md)) and starts
  encrypting and uploading. The drop zone says how large a file may be: "Up to 10 MB per file, or 100 MB with a free
  login" (_free login_ logs in), or only "Up to 100 MB per file" when a login wouldn't raise it. Both numbers come from
  the stream's `Limits`; until those arrive, the line is kept empty. A start with only files over the limit starts
  nothing and says so: "holiday-video.mp4 is 11 MB. Without a login, files can be up to 10 MB.", with _Log in to send
  it_ when that would send it. Several files chosen or dropped at once become one item each; and **Receive**: a code field and _Join_. There's no "+ New clipboard" button: the
  start area is how you start or join one.
- **In a clipboard, the start area is two buttons**, _Send_ and _Receive_, beside the hero (under it on mobile), so
  the clipboard is near the top of the page. "In one" is `clipboardsIn`: owned, joined (an own device that joined by
  itself too) or asking to join. With none, it's the whole start area again. Each button opens its box under them
  ("Send something new", the drop zone; "Receive", the code field), one at a time, with _Close_. A box closes by
  itself once the start or join went out, and opens by itself to show why one failed. Pasting and dropping
  anywhere on the page work the same with no box open; a drag lights up _Send_.
- **Clipboards**: every clipboard this device is in, on a full-width grey band, each a folding card. Signed in,
  also every open clipboard of the account, whichever device started it. Newest first, by when each clipboard
  started. Live ones open on their own; waiting ones whose owner is inactive, and those started before login
  ("This device only"), are folded.
  - **A card's headings on a phone**: the chip ("Open", "Waiting") shares the first line with the clipboard's code (and
    the owner device's icon, on another device's clipboard), and the line under it has the card's full width. The
    headings in its body do the same with theirs ("3 items", "2 of 10 devices").
  - **Adding to a card** (_Add more_, _Send something back_): four buttons, Files, Paste clipboard, Text and Secret,
    and how large a file may be ("up to 10 MB per file").
    On a phone (`useNarrow`), a tap anywhere on the zone opens a menu of the same four instead, so a phone can send
    everything a desktop can.
  - **Owner card** — left: _Add more_ (a drop target of its own), the items, the code with link and QR (_Copy_,
    _New code_; hovering, clicking or tapping the QR shows it 3× as big, "Scan to join"), the idle countdown with
    _Extend_ and "Keep this tab open, or nobody else can join." (on a phone, "Stay on this page, …"). Right: "In this clipboard", one collapsible row per member with _Remove_ and what that member sent back (with _Download_, _Copy_ or _Reveal_, and upload
    progress); join requests with _Approve_ / _Reject_; the device count against the owner's limit; Activity
    (folded); _Close clipboard_. On a phone (`useNarrow`) the rows waiting for an answer (`needsAnswer`) come first on
    the card, above _Add more_, and the link has a line of its own with _Copy link_ and _New code_ under it.
  - **Member card** — left: "From <owner>", the owner's items with _Download_, or _Reveal_ and _Copy_ for a
    secret, then the countdown. Right: "Sent to <owner>", _Send something back_ (a drop target that sends to the
    owner only) and what this device sent, Activity (folded), _Leave clipboard_ (_Leave_ and _Close clipboard_
    when the owner is one of the account's devices).
  - **Waiting card** — an own device's clipboard whose owner is inactive: "Open clipboard.now on <device> so this
    device can join", and _Close clipboard_.
  - A code, link or QR join shows a waiting card ("Waiting for <owner> to let you in", "You appear to them as …",
    and the confirmation code) until the owner approves. The link is the home page with the code in the fragment
    (`/#7Q4-KX9`): it fills in "Receive" and joins, exactly like typing the code, then the page scrolls to the
    clipboard's card, whose element ID is the code (`7Q4-KX9`). There's no separate receiver page. A code whose
    clipboard has closed shows "This clipboard has closed. Ask for a new code." A clipboard that closes while this
    device waits leaves a card too, "This clipboard closed before <owner> let you in. Ask for a new code.", until
    _Dismiss_ (`client/joining/notices.ts`).
  - **Confirmation code** (4 characters, such as `K7Q2`), only while a join waits: on the request line in the
    owner card, in normal weight ("Lychee asks to join · check code 9HXW"), and highlighted on the member's waiting
    card and on invites. A tooltip says the other screen shows the same code and to reject or cancel if it
    doesn't. For an invite it stays on the owner's row until _Let in_, and on the invited device after _Accept_ until the
    first of the owner's items opens there (only a device let in gets keys). A
    refused _Accept_ (full, owner inactive, clipboard limit) shows on the invite's card. Not shown once the member
    has joined, except for one of the account's own devices: there it's on the owner's row for that device and on
    the device's card, in normal weight, for as long as the clipboard is open, also after joining and when the
    devices trust each other. The commit, answer and reveal steps run by themselves, with no UI and no click, for
    every request, invite and own device. See
    [the confirmation code](../../docs/transfer-protocol.md#the-confirmation-code) and
    [what each tab checks itself](../../docs/joining.md#what-each-tab-checks-itself).
  - **Invite accepted**: the owner's row says "Kiwi accepted · check code K7Q2" with _Let in_. The owner tab sends
    it no key before that click. The invited device's card has the chip "Waiting" and "You accepted. Waiting for
    <owner> to let you in" in place of the items, until the first one opens. _Send something back_ stays: a device let
    into a clipboard with nothing in it can't tell that it's in.
  - **New own device**: its request row says "New device: <name>" with _Trust & accept_ / _Reject_. _Trust &
    accept_ opens a "Trust this device?" pop-up with the confirmation code, _Trust_ and _Cancel_. The new device
    joins by itself: its card says "Waiting for <owner device> to trust this device" with the same code, in normal
    weight. It never trusts the owner device by joining, and has no button for it. A known device whose key changed
    shows a warning instead of joining by itself; its user can still join with the code. A join that ended doesn't
    start again by itself; the code joins again. Typing the code of one of the account's clipboards goes this way
    too.
  - **A request that didn't get through**: when an invite's or own device's request fails with no reason the card
    can name, the card says "Couldn't ask to join. Try again." and the join doesn't start again by itself. See
    [errors the client acts on](../../docs/joining.md#errors-the-client-acts-on).
  - **Too busy**: when the API rate limits something the person asked for (starting a clipboard, _Join_,
    _Extend_, _New code_, _Download_, _Accept_ on an invite, _Close clipboard_, _Delete_, _Approve_ / _Reject_ /
    _Let in_), the place they clicked (the start area, Receive, a pop-up or the card) says "Too busy right now. Try
    again in a moment." and the button stays usable. Nothing retries it by itself.
  - **Your own items** show "You" and one action that changes with the upload: _Cancel_ while it uploads, then a
    check icon for a moment once it's uploaded, then a _Delete_ (trash) icon. The owner can also _Delete_ what a
    member sent. See [items](../../docs/items.md#cancelling-and-deleting). An upload stopped because the file
    changed on disk says "This file changed while it was sending. Send it again."
  - **Who has downloaded them** (`ui/cards/downloads.ts`): the info line of your own items says "Kiwi is
    downloading", then "Downloaded by Kiwi" with a check icon ("Kiwi and Plum", "Kiwi and 2 more"), in place of
    "uploaded". On the owner card it's the members, on the member card's "Sent to <owner>" the owner. Downloaded
    means that device has all of it: a file saved, a text copied, a secret revealed or copied. Its tab reports it
    (`client/items/reports.ts`), and Activity logs it on both sides. See [items](../../docs/items.md#downloading).
  - **Big downloads**: a _Download_ larger than `DOWNLOAD_IN_MEMORY_MAX` opens the browser's save picker on the
    click and streams to the chosen file. A browser without one doesn't start it, and the item says "This file is too
    big to download in this browser. Try desktop Chrome or Edge."
- **The browser tab's title** (`ui/title.ts`) says who waits for this device's user, for someone who went to another
  tab after sending the code: "(1) Currant asks to join · clipboard.now", "(1) Kiwi accepted your invite · …", or how
  many when there are more. It goes back to the page's own once nobody waits. `usePageMeta` (`ui/page.ts`) is the one
  place that sets `document.title`.
- **Paste shortcut**: the page names ⌘V or Ctrl+V only on a device with a keyboard (`hasPasteShortcut`).
- **On this network**: other devices online from the same public IP, each with its status and _Invite_.
  Signed in, _Invite_ opens a menu of the clipboards this device owns plus "+ New clipboard". This device's own
  card has _Rename_.
- **My devices**: the account's other devices (this one is under "On this network"), each with its status and
  _Rename_ (names are saved through the API). No _Add_: they join the account's clipboards on their own. Logged
  out, a "Log in" prompt instead. Hidden entirely when login is off. Device cards never show which clipboards a
  device is in.
  Signed in, _Manage_ opens a pop-up of the account's other devices, each with _Remove_, which asks first. Removing
  one, such as a lost phone, takes it off the account, and the other devices stop trusting it (see
  [logging in and out](../../docs/devices.md#logging-in-and-out)). A removal that fails says "No longer trusted on
  this device. Still on your account." (the busy message when it's rate limited).
- **The language** (🌐 and its name) opens a list of the languages, each by its name in itself, with no flags, the page's
  own ticked. One whose texts don't load says so in the list, and the page stays as it was.
- **About and Q&A** below, then the footer. The header menu is Home, Contact (the
  [Contact page](#contact-page); hidden without `VITE_CONTACT_EMAIL`) and a GitHub link (`VITE_GITHUB_URL`; hidden
  when empty). On mobile the three are in the ☰ menu, and _Log in_, or the user chip, stays beside it; a long name is
  cut short.
- **Anonymous users are in one clipboard at a time.** Dropping, pasting, entering a code or accepting an invite
  while in one opens a pop-up: _Log in_ / _Leave (or close) and continue_ / _Cancel_.
- **Login opens in a pop-up window**, never a redirect, so the tab's clipboards and keys survive it. A clipboard
  started before login stays on this device only. With several ways to log in (`VITE_LOGIN_PROVIDERS`), every
  _Log in_ opens a "Log in" pop-up listing them, each with its provider's logo, two to a row when there's room
  ("Sign in with Google", "Sign in with GitHub", "Sign in with Microsoft", "Sign in with Apple", "Sign in with
  Meta" for `facebook`, "Sign in with Twitter" for `twitter`, then _Cancel_); with one, or the demo's simulated
  login, its window opens at once. A login that fails says why in that pop-up (the browser blocked the window; the
  email logs in another way; anything else: "Couldn't log in. Try again."), whose buttons try again; one the person
  closed says nothing.
- **Email login** (`email` in `VITE_LOGIN_PROVIDERS`): the "Log in" pop-up always opens, and under the providers,
  after a line "or sign in with", has an email field ("Email address") and _Sign in_. It emails a sign-in link (no
  password) and says "Check your email for the sign-in link. We sent it to <email>. Open it in this browser, and
  this tab logs in by itself.", the button now _Send the link again_. Not an address: "Enter a valid email
  address."; too many links: "Too many sign-in emails. Try again later."; anything else: "Couldn't send the link.
  Try again." The login comes from the [link page](#the-email-link-page), in another tab: this one follows it
  without reloading, and the pop-up closes. Email alone: the field right under the heading, with no line.
- **Other tabs share the login**: a login or logout in one tab reaches the others, which follow it (see
  [logging in and out](../../docs/devices.md#logging-in-and-out)).
- **A login token the API refuses** (a bare `unauthenticated`, though the token was renewed before it went): the
  page says "Your login was refused. Log out, then log in again." above the clipboards, until the login changes or
  a stream connects again.
- **Logging out**: the user chip in the header opens a menu with _Log out_ (also on mobile). When this device is in
  a clipboard, a pop-up asks first: "Logging out leaves every clipboard you're in."
- A clipboard lives only in its owner tab's memory: warn before a reload or close takes the tab out of the
  clipboards it's in (it ends the owner's part; a member would need letting in again), and tell the API when the
  tab goes away. An empty clipboard closes; one with members stays open for them to download, and their cards say
  "<owner> has left. You can still download what they shared until it closes." with _Send something back_
  hidden. Two tabs are two separate owners.
- Only existing design tokens, styles and icons from the mockup, apart from the login list's provider logos
  (`src/ui/providerLogos.tsx`) and the Contact page's mail icon. Text buttons show a border on hover.
- Code that touches the OS clipboard is named `systemClipboard`, never `clipboard`.
- Each device shows its name, type and OS. Browsers can't read the hostname, so a browser device gets a random
  fruit name from `@clipboard/protocol`, kept in device storage (IndexedDB on the web). A name just drawn (the first
  run's, or the new device's at logout) is checked once, on the first presence event, against "On this network" and
  "My devices", and drawn again when it's taken (`devices.ts`; see
  [a new device's name](../../docs/devices.md#a-new-devices-name)). The demo makes its page's device itself, as an
  earlier visit would have, with a name no fake device has, so there it shows at logout.

## Contact page

`/contact` (`src/ui/contact/ContactPage.tsx`): how to reach us. A card with the contact email (`VITE_CONTACT_EMAIL`)
and one with the source code's GitHub page (`VITE_GITHUB_URL`; hidden when empty). Without a contact email there's no
such page: its links are hidden, and the build has no `contact.html`.

- **Going between pages never loads one**: a page load would end the tab's clipboards. Link to a page with
  `followLink` and `usePageHref` (`src/ui/page.ts`), never a bare `href`.
- **The home page stays, hidden**, while Contact is open (React's `Activity`), so its cards are as they were on the
  way back. Its effects are off meanwhile: a paste or drop on Contact starts nothing, and a revealed secret hides. A
  file dropped on Contact is refused, or the browser would open it in place of the app.
- The web server must answer `/contact` with `contact.html`, and `/vi/contact` with `vi/contact.html`. Cloudflare Pages does; Vite's dev server sends
  `index.html`, which works too.

## The email link page

`/login/email` (`src/ui/emailLink/EmailLinkPage.tsx`, from `startPage.tsx`): where an email's sign-in link opens,
with the email login only (otherwise the build has no such page). It finishes the login in its own tab and starts no engine,
stream or clipboard; the tab that asked follows the login by itself.

- "Logging you in…", then one card: _You're logged in_ ("Your other clipboard.now tab is logged in too. Go back to
  it to carry on with your clipboards."; also for a used link opened again where it logged in); _Finish logging
  in_, when the link was opened in another browser (no email kept, or not the link's), with the email field and
  _Log in_ (an email that isn't the link's: "Enter the email this link was sent to."), then _You're logged in_ for
  this browser only ("This browser is logged in. To log in on the other device too, choose Log in there and open
  the new link on that device."); or _This link has expired_ (used, too old, or no link). Logged in or expired,
  _Start a new clipboard_ loads the home page in this tab, and the link leaves the address, so a reload doesn't try
  it again. A link that couldn't be tried (the network) says to reload, which tries it again.
- The tab that asked shows the login at once, but what waits on it (the one-clipboard pop-up's _Log in_, say) goes
  on only once the engine has followed it (`followingLogin`): registered, and the stream taken over with the token.
- The web server must answer `/login/email` with `login/email.html`, query and all: without it, no email login works.

## Owns

- UI, routing, client state, and the browser adapters for `@clipboard/protocol` and `@clipboard/crypto` (IndexedDB
  device key storage, Clipboard API, file reading).

## Must not

- Send plaintext content or keys to the API. Everything goes through `@clipboard/crypto` first.
- Talk to anything but `services/api` and the storage URLs the API signs (plus Firebase Auth when login is on).
- Hard-code limits, or read them from an env var. They come from the stream's `Limits`, what a login would allow
  included; the API enforces them and returns a clear error, which the app shows.
- Fetch its configuration from the API. Configuration comes only from `VITE_*` env vars at build time.
- Show login UI unless `VITE_AUTH_PROVIDER=firebase` and all `VITE_FIREBASE_*` values are set. The demo
  (`VITE_API_URL=mock`) simulates login with no provider.

## May depend on

`@clipboard/proto-gen`, `@clipboard/protocol`, `@clipboard/crypto`, `@clipboard/config` (types and public
defaults only).

## Commands

```sh
yarn workspace @clipboard/web dev        # vite; VITE_API_URL unset or mock: the in-tab demo
yarn workspace @clipboard/web build      # → dist/; needs VITE_API_URL (a URL, a path or mock)
yarn workspace @clipboard/web test       # vitest
yarn workspace @clipboard/web typecheck
```

## Env vars

| Var                         | Notes                                                                                                                                                                                                                                  |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_URL`              | No default. The URL of `services/api`, a path on the page's own origin (`/`, resolved there, so one build works behind any hostname), or `mock` for the in-tab demo. Unset: the demo in `vite` dev; a build fails                      |
| `VITE_GITHUB_URL`           | GitHub link in header and footer; default `https://github.com/nwebxyz/clipboard`, empty hides it                                                                                                                                       |
| `VITE_CONTACT_EMAIL`        | The address on the Contact page; default `hello@clipboard.now`. Empty: no Contact page, and no link to it in the header and footer                                                                                                     |
| `VITE_SITE_URL`             | The app's own origin, for canonical URLs, the share image, the sitemap and `llms.txt`. Unset: none of these                                                                                                                            |
| `VITE_PRERENDER`            | `true` writes each page's text into its HTML ([above](#pages-for-crawlers)). Default `false`                                                                                                                                           |
| `VITE_AUTH_PROVIDER`        | `firebase` or `none` (default). Match the API's `AUTH_PROVIDER`. `firebase` turns login on only with all four `VITE_FIREBASE_*` values; without one, the app runs anonymous-only and logs one warning naming it                        |
| `VITE_LOGIN_PROVIDERS`      | The ways to log in, comma-separated, in order: `google`, `github`, `microsoft`, `apple`, `facebook`, `twitter`, and `email` (the email field, always last). Default `google`. Another name fails the build. Read only when login is on |
| `VITE_FIREBASE_API_KEY`     | Needed when `VITE_AUTH_PROVIDER=firebase`                                                                                                                                                                                              |
| `VITE_FIREBASE_AUTH_DOMAIN` | Needed when `VITE_AUTH_PROVIDER=firebase`                                                                                                                                                                                              |
| `VITE_FIREBASE_PROJECT_ID`  | Needed when `VITE_AUTH_PROVIDER=firebase`                                                                                                                                                                                              |
| `VITE_FIREBASE_APP_ID`      | Needed when `VITE_AUTH_PROVIDER=firebase`                                                                                                                                                                                              |

## Conventions

- Sentence case in all UI text ("My devices", "On this network").
- Handle `AccessError` in one ConnectRPC interceptor, before any domain error. `REASON_IP_BLOCKED`: show "Access
  from your network is blocked." and stop calling the API, with no stream reconnect. `REASON_LOGIN_REQUIRED`, or
  `create_disabled` in the stream's `Limits` event: show "Anonymous sharing is temporarily unavailable.
  Log in to continue." with a login button in place of starting a clipboard or adding items.
- Real-time updates (presence, invites, join requests, clipboard events) use ConnectRPC server-streaming. Browsers can't do
  bidirectional streaming.
