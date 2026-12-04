# Daily Games Speedrun Website

Static catalogue of every daily game playable in the [Daily Games Speedrun](../README.md) browser
extension — with search, category filtering, per-game detail pages, and extension install
instructions.

Built with [SvelteKit](https://svelte.dev) and prerendered to a fully static site with
`@sveltejs/adapter-static`.

## Development

```sh
npm install
npm run dev        # local dev server
npm run build      # static output in build/
npm run preview    # preview the production build
npm run check      # svelte-check
```

## Adding a game

The game catalogue lives in `src/lib/data/games.json` and is the **single source of truth**
for both this site and the extension. Each entry has:

- Site fields: `slug`, `categories`, `publisher`, `description`
- Extension contract fields: `name`, `url`, `icon`, `winCheck`, `loseCheck`, `scoreButton`, plus optional `frameUrl` when gameplay runs inside an embedded iframe

Store each game's artwork in both `static/game-icons/` and
`../extension/public/game-icons/`, and set `icon` to its path relative to those
public directories (for example, `game-icons/wordle.png`). The website adds its
configured base path when rendering; the extension resolves the same path from
its package root.

For `storage` and `cookies` checks, `key` reads one key, while `keyPrefix` and
`keySuffix` scan matching keys. `entryPath` selects independent puzzle states (for example
`states.*`) and `idPath` identifies a new day when one object is reused (for
example `gameId`). When `entryPath` is present, `path`, `idPath`, and
`counterPath` are relative to it. Use `increases` only for cumulative counters
such as Wiki Game Daily's `daysCompleted`, not for a daily game ID. Use `exists`
when the appearance of a completion record itself is the win condition, as with
Minigolfle's daily result entries.

The `cookies` type reads page-visible cookies instead of `localStorage`, parsing JSON
values and also accepting plain strings. Use `idKey` when the daily identity lives in a
second key in the same source (for example Squirdle's `d_secret_poke`). `idPath` is
optional for `idKey`; without it, the entire value identifies the puzzle.

Categories are listed in the `categories` array at the top of `games.json`, and each game's
`categories` array can contain any number of them. Colors are assigned automatically from a
palette by position in the top-level list — just append a new category to the list and it gets
the next color (sky, emerald, violet, rose, teal, fuchsia, lime, indigo, then it cycles).
Appending at the end keeps existing category colors stable.

After editing the catalogue, run:

```sh
npm run sync:links
```

This regenerates `../extension/public/links.json` (what the extension loads — including `categories` and
`publisher`, which power the extension's settings search/filter) and updates the
content-script `matches` in `../extension/chrome/manifest.json` and
`../extension/firefox/manifest.json` (so win/lose detection runs on every game's site).

## Deployment

The [Deploy website workflow](../.github/workflows/deploy-website.yml) builds and publishes the
site to GitHub Pages after every push to `main`. You can also run it manually from the Actions
tab.

To enable deployment, open the repository's **Settings → Pages** and select **GitHub Actions**
under **Build and deployment → Source**. The workflow supplies the correct base path for project
Pages sites and custom domains automatically.

For other static hosts, run `npm run build` and publish the `build/` directory. Set `BASE_PATH`
during the build if the site will be served from a subpath.
