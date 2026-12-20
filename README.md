# HomeView

> [!CAUTION]
> This app is not fully completed. There are many enhancements still to do, and some known bugs. See [Still to do](#still-to-do).

HomeView is my project for running a smart home and sharing solar power with neighbours. It's a web app written in React and TypeScript, with Supabase behind it for the database, login and server functions.

In the app you can:

- switch appliances on and off, and pick a good time to run them based on grid carbon
- watch solar, battery and home load on the Home Flow page
- share power or ask for it, in a 3D view of the neighbourhood
- use a wallet for what you earn and spend on shared power
- ask the Home Assistance chat about your own energy data

There's a hardware part too. An ESP8266 and a relay switch a real light from the app, with one sketch for Home A and one for Home B. Wiring and setup are in [hardware/README.md](hardware/README.md).

## Running it

You need Node 22.18 or newer.

```bash
git clone https://github.com/rabhilash247/energy-view.git
cd energy-view
npm start
```

That's all. The first run creates `web/.env`, installs the web packages and starts the app on http://localhost:1803. If that port is busy it moves to the next free one and prints the address.

## Settings

The app reads these from `web/.env`:

- `VITE_SUPABASE_URL` is the Supabase project URL
- `VITE_SUPABASE_ANON_KEY` is the public anon key
- `VITE_WALLET_MODE` stays as `sandbox`

`npm start` copies them from `.env.example`, which already points at a Supabase project. Change the first two to use your own. `npm run check-env` tells you if one is missing.

Server keys go into Supabase as secrets, never into `web/.env`:

- `ELECTRICITY_MAPS_API_KEY` for grid carbon data
- `ANTHROPIC_API_KEY` or `LLM_API_KEY` for the chat (without one it still answers from live data)
- `RESEND_API_KEY` and `RESEND_FROM_EMAIL` for email. Without the key, alerts are only logged and wallet codes can't be sent
- `RAZORPAYX_KEY_ID`, `RAZORPAYX_KEY_SECRET` and `RAZORPAYX_ACCOUNT_NUMBER`, for real UPI payouts. Those are switched off for now, see Still to do
- `ALERT_WEBHOOK_SECRET` to protect the alert function

Supabase fills in `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` by itself.

The Python wallet code in `server/wallet` reads `WALLET_ENCRYPTION_KEY`, `WALLET_WEBHOOK_SECRET` and `WALLET_PROVIDER_MODE`. All three have sandbox defaults, so you can skip them while trying it out.

## Using your own Supabase

```bash
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push
npx supabase secrets set ELECTRICITY_MAPS_API_KEY=your_key
npx supabase functions deploy
```

Two more things after that:

- Add `homeview_project_url` and `homeview_service_role_key` to Supabase Vault, so the carbon data refreshes every 30 minutes.
- Run `grid-refresh` once from the dashboard so there's something to show.

Don't run `supabase/seed.sql` on a live project. It's only for local testing.

`npm run verify-go-live` checks the live setup.

## Tests

```bash
npm test
```

One command runs all the tests and prints coverage. It needs Python 3 as well as Node, and fails if a test fails or line coverage drops below 60%. Last run: 96% of lines in the TypeScript backend and logic, 92% in the Python wallet code.

What counts: the Supabase functions, the shared types, the wallet services, the data hooks and other logic in `web/src`, and `server/wallet`. What doesn't: the React screens, the 3D house models, the translation text and the generated database types. The exact list is in `tests/coverage-scope.mjs`.

`tests/user-flow.test.mjs` walks through the main flow: open the dashboard, switch the light on so the ESP8266 sees it, sync a meter reading, ask the chat to run the washing machine, get paid for sharing and withdraw, and send a fault alert. It runs the real app and function code against a stand-in for Supabase held in memory, so it says nothing about the database rules, a real browser or the hardware itself.

## Speed checks

```bash
npm run perf
```

This runs both checks, which takes a bit over 30 minutes. You can run them one at a time.

`npm run perf:load` builds the app, serves it over a slowed connection (10 Mbit/s, 40 ms), opens your browser and times how long the appliance cards take to show. It passes under 3 seconds. It uses sample data, so time spent in Supabase isn't included. Last run on a Mac in a Chromium browser: 0.5 to 0.6 s, and 2.75 s at 1 Mbit/s (`npm run perf:load -- --mbps 1`).

`npm run perf:meter` sends a meter reading every 5 seconds for 30 minutes and passes if less than 2% go missing. By default it runs the real `device-sync` function against a database in memory, so it checks my code and not Supabase or the network. Last run: 30 minutes, 360 readings sent, 360 stored, 0% lost. To measure a deployed project:

```bash
SUPABASE_ANON_KEY=your_anon_key SUPABASE_USER_TOKEN=your_login_token npm run perf:meter -- --url https://YOUR_PROJECT_REF.supabase.co --home YOUR_HOME_ID
```

That writes real rows to `energy_readings`, so use a test home. The token is the access token of a signed-in user who owns that home.

## Other checks

```bash
npm run typecheck
npm run lint
npm run build
```

## Folders

- `web/` is the app
- `supabase/` has the database migrations and server functions
- `shared/` has the types both of them use
- `server/wallet/` is the Python wallet code
- `hardware/` has the ESP8266 sketches, wiring and schematic
- `tests/` has the backend, logic and main flow tests
- `docs/` has planning notes
- `scripts/` has the start, test and speed check scripts

## Still to do

- check the wallet balance and OTP on the server, then turn real UPI payouts back on (`REAL_PAYOUTS_ENABLED` in `supabase/functions/wallet-payout/index.ts`)
- fix: asking the chat "is the washing machine on?" switches it on, because any message with "on" is treated as a command
- fix: in the demo wallet a failed withdrawal gives the money back twice, and the Python balance check counts it twice too
- a test that drives the app in a real browser
- a meter data loss run against the live project
- the battery display code for the EV station
