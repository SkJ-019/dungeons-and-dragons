# Lanternfall

A two-player roleplaying table with an AI dungeon master, using the 2024 fifth-edition SRD.

## Set up
1. Run `supabase/migrations/0001_core.sql` in the Supabase SQL editor.
2. Fill in `SUPABASE_SECRET_KEY` and `GEMINI_API_KEY` in `.env.local` (see `.env.example`).
3. `npm install`, then `npm run dev` and open http://localhost:3000.

## Where things are
- `src/lib/engine`: dice, character building and the tools the DM can use. Pure code, tested.
- `src/lib/ai`: model providers and fallback, the DM's instructions (`prompt.ts`), the turn loop.
- `src/lib/server`: actions players can take, running and saving DM turns.
- `src/components`: the interface.
- `scripts/import-srd.mjs`: refreshes the rules data in `src/data/srd`.

`npm test` runs the tests.

This work includes material from the System Reference Document 5.2.1 by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd, licensed under CC BY 4.0. Rules data structured by the 5e-bits project.
