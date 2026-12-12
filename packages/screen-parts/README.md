# Common screen parts

One package of screen parts for Studio, Authoring, the RL Gym and the SME app: the one theme, the one page frame, the standard field controls, the seventeen standard widgets with their phone forms, the five chart kinds, the one renderer, and the Skills icon and screen. Nothing in it knows a template, a project or a product's data.

React 19, Tailwind 4, TypeScript. No product is wired to it yet; that is each product's own later work.

## What is where

| Folder | Holds |
|---|---|
| `theme/` | `theme.css`, the one place a colour, typeface or shadow is set; `tokens.ts`, the same values as data (a test keeps them equal) |
| `src/controls/` | The field controls, and `control-for.ts`, the fixed table from a field's kind to its control |
| `src/widgets/` | The widgets, Save and Submit, and the purple helper |
| `src/charts/` | The five chart kinds and the table that goes with every chart |
| `src/frame/` | The page frame |
| `src/skills/` | The Skills icon, the Skills screen, and the local-or-GCP check |
| `src/renderer/` | The renderer. `definition.ts` is what it reads, in its own words; `c1-adapter.ts` is the one file that reads task C1's shared contracts (screen definition, project wording, template fields and setup needs; aligned to commit 4a68023) and turns them into that |
| `sample/` | The sample page |
| `test/` | Unit and render tests (Vitest). No browser is started |
| `test-output/` | The kept output of the last full test run |

## Use in a product

In the product's global stylesheet, after `@import "tailwindcss";`:

```css
@import "@praxis/screen-parts/theme/theme.css";
@source "<path to>/packages/screen-parts";
```

Then import parts from `@praxis/screen-parts`. A part uses the theme's names only; a test fails if one sets a colour, font or size of its own.

## Run

```bash
pnpm --filter @praxis/screen-parts test
```

```bash
pnpm --filter @praxis/screen-parts typecheck
```

```bash
pnpm --filter @praxis/screen-parts sample
```

The sample page opens at http://127.0.0.1:19110/ on this computer only. It shows every control and widget in the one theme, light and dark, at desktop and phone width, with the frame as each of the four products would show it.

## Not yet settled

The theme's values were approved by the owner on 12 Dec 2026; a change to any value needs his word. The Skills screen does nothing when the product runs locally; what it does in GCP is not built.
