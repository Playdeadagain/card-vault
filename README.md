# Card Vault

A free card collection tracker for iPhone. It runs as a home-screen web app, so there's no App Store and no Apple developer fee. It covers Pokémon, Magic: The Gathering and Yu-Gi-Oh!, and shows all values in CAD.

## Put it on your iPhone (free, one time, about 5 minutes)

1. Make a free account at https://github.com (skip this if you already have one).
2. Click **+** (top right), then **New repository**. Name it `card-vault`, set it to **Public**, and click **Create repository**.
3. On the next page, click **uploading an existing file**. Drag in every file from this folder except `README.md`. Click **Commit changes**.
4. Open the repo's **Settings**, then **Pages**. Under *Branch*, choose `main` and `/ (root)`, then click **Save**.
5. Wait about a minute. Your app is then at `https://YOUR-USERNAME.github.io/card-vault/`.
6. On your iPhone, open that link in **Safari**. Tap **Share**, then **Add to Home Screen**.

It now opens full-screen like a normal app.

## Live scanning (like the video)
- **Scan tab, Pokémon:** point your camera at a binder page and leave it there. Price tags appear on every card by themselves, with no button to press. The most valuable card glows green with a big **Market** price on it.
- Pick **Binder 3×3**, **2×2** or **1 card** at the top so the grid matches what you're pointing at.
- Turn the page and the tags clear, then the new cards get recognized.
- **Tap any card** to see its details. Type in the seller's asking price to see your profit right away, then **List it**.
- The red button pauses (freezes) the live view. Tap it again to go live.
- **How it works:** every Pokémon card's artwork has a fingerprint (fp/pokemon.bin, about 1 MB, downloaded once). The phone matches what it sees against those fingerprints, on the phone itself, for free.
- **Magic and Yu-Gi-Oh!** still scan one card at a time by reading the card's text.
- **Flips tab:** tracks what you've listed and sold, and your total profit.

### Keeping the card list up to date
New Pokémon sets come out every few months. To add them, run this on the computer, then upload the two new files in `fp/`:
```
cd tools
npm install
node build-fingerprints.mjs
```

## Updating later
Upload the changed files to the same repo. The app picks up the new version the next time it's opened.

## Data
- Prices come from free public sources: TCGdex (Pokémon), Scryfall (Magic), YGOPRODeck (Yu-Gi-Oh!) and European Central Bank exchange rates. None of them needs an account or key.
- Your collection is stored on your phone only. Use **Settings → Export backup** now and then.
