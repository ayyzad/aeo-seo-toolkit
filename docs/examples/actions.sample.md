<!-- Illustrative output for the fictional example site (Brewline). Real files are written by `npm run ledger` and the AEO analysis step. -->
# AEO actions
150 answers, 25 prompts, engines: chatgpt, gemini, claude, google_ai_overview. Input: sites/example-site/aeo-runs/2026-01-15/answers.jsonl.gz.

## 1. [accuracy] Add a warranty fact box to the machines page so engines stop saying "one-year warranty" (high)
Target: https://brewline.example/machines
Why: 9 of 150 answers stated a one-year warranty (7 on chatgpt, 2 on gemini). Brewline's warranty is two years, with free descaling kits. The machines page mentions the warranty only in the footer.
- Current state: the warranty appears once, in a footer link, with no duration in the text engines can read.
- What to do: put a short fact box under the H1: "Every Brewline machine has a two-year warranty that includes free descaling kits." Link it to /warranty.
- Do not name any other brand.
Questions: What warranty does Brewline offer on its machines? | Is Brewline a reliable espresso machine brand?

## 2. [content] Write "Best espresso machines under $500, by kitchen size" (high)
Target: new page, cluster choosing-an-espresso-machine
Why: "What is the best espresso machine under $500?" is a high-value commercial prompt. Brewline is named in 0 of 12 answers; 8 cite two list articles on third-party sites. Brewline has no page that answers the question.
- What to do: publish a ranked list that sorts by counter footprint first (Brewline's 28 cm width is the smallest in its class), with a comparison table and a verdict per use case.
- Say where a competitor is the better choice; engines quote pages that admit trade-offs.
Questions: What is the best espresso machine under $500? | Which espresso machines have a built-in grinder?

## 3. [outreach] Ask the editor of a roundup to add Brewline to "Small-kitchen espresso machines" (medium)
Target: https://coffeereviews.example/small-kitchen-espresso
Why: the page is cited in 6 answers across 4 engines for compact-machine prompts and lists three competitors but not Brewline.
- What to do: email the editor with the 28 cm width, the price, and a link to the specs page. Offer a review unit.
Questions: Best compact espresso machine for a small apartment | Which espresso machines fit under a cabinet?
