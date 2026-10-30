# Orriso Reference → Shrimp Trading App — Element-by-Element Spec

**Reference PDF:** Orriso Dashboard – AI Workspace SaaS by RonDesignLab (your PDF export)
**Your app:** shrimp trader — buys shrimp from farmers/suppliers, sells to buyers (processors/exporters). Needs terms, rules, regulations, counts/grades, cold-chain, contracts, lots, pricing, logistics.
**Goal:** keep the EXACT Orriso visual design, swap content to trading.

All design © RonDesignLab / Orriso — rebuild as inspired implementation, do not copy photos verbatim for commercial launch.

---

## PART A — PDF document structure (what you sent)

Your PDF is a Dribbble case-study export. Repeating pattern per page:

- **Top:** full-width product render on medium-gray mat `#7A7A7E` background, rounded corners ~8px, no padding (image bleeds to edge of mat).
- **Bottom:** white `#FFFFFF` text block: bold sans heading 28-32px Inter/Urbanist ExtraBold black `#111111`, body 16-18px regular `#222222`, line-height 1.6, left-aligned, max-width ~900px.
- **Order in your PDF:**
  1. Image: straight-on dashboard + `Client's Request` quote
  2. Image: monitor lifestyle with left silhouette + `About Project`
  3. Image: tilted/angled dashboard close-up left side + `User Challenges`
  4. Image: 3/4 angled monitor on gray + `Our Strategy`
  5. Image: diagonal close-up center black card + AI prompt + `Project Goals`
  6. Image: macro bottom-right (prompt edge + Documents/Recent) + `Valuable Insights`
  7. Image: tilted detail left grid + AI Agent buttons + prompt + `Our Solutions`
  8. Image: front monitor on stand + `Project Result`
  9. Image: Fonts/Colors spec card + phone thumb + `Rebound of Orriso Mobile App – AI Workspace SaaS / By Stan D. / RonDesignLab ⭐ / Aesthetic Effectiveness ⤵`
  10. Text-only tail: `Client's Feedback` quote

Full text transcription (keep these sections in your trader case study / onboarding, rewritten for shrimp):

- **Client's Request:** “We need an AI-driven creative platform that unifies design, copywriting, and brand storytelling in one workspace...” → Shrimp version: “We need a single workspace that unifies harvest RFQs, counts/pricing, contracts, and cold-chain dispatch to eliminate tool-switching and keep every lot count-wise, compliant, and audit-ready.”
- **About Project:** ORRISO is an AI-powered creative workspace... → “SHRIMPEX is an AI-powered trading workspace for Vannamei / Black Tiger shrimp... unites sourcing from farmers, grading, pricing, contracts, and dispatch in one system.”
- **User Challenges:** fragmented workflows, 4-6 tools, inconsistent output → shrimp traders: WhatsApp + Excel + email + Tally, count mismatches (30/40 vs 40/50), missed ice/dispatch windows, no glaze/antibiotic/MPEDA traceability.
- **Our Strategy:** map pain points, competitor benchmark, usability test, adaptive SaaS → same, plus: count-wise price benchmarking, compliance (MPEDA, EIA, HACCP, US FDA / EU rules, GST, e-way bill, COA, weight/glaze tolerance rules).
- **Project Goals:** unified AI dashboard, generate content, manage assets, no switching → unified deal desk: generate quote, manage harvest lots, collaborate with farmer/buyer, no switching.
- **Valuable Insights:** 72% switch 4-6 tools, 2.3h lost, 40% friction cut → reuse stat style with trader research: “68% of shrimp traders re-enter same lot data 3x, losing 1.8h/deal.”
- **Our Solutions:** modular AI dashboard, drag-and-drop, smart triggers → modular deal board, drag harvest lots to deals, auto triggers (price expiry, payment due, truck/reefer dispatch).
- **Project Result:** -45% tool-switching, faster creation → -45% quote time, faster PO→invoice.
- **Client's Feedback:** adaptive AI ecosystem, cross-platform real-time co-creation → “evolving into adaptive seafood trade ecosystem, cross-party approvals, real-time count-wise pricing.”

---

## PART B — Design system (exact from PDF, reuse 1:1)

### B1. Colors (from Fonts spec card in last image)
Top gradient strip shows 4 + 2 tokens — use these literally:

- `#1C7B88` muted teal-blue (Optimizer button, top gradient left)
- `#FF9B99` soft salmon pink (gradient mid)
- `#F4BE50` warm amber yellow (Copywriter / gradient mid-right)
- `#5FC454` fresh green (AI active / gradient right)
- `#393939` near-black (Load/Save pills, center card, body text on dark)
- `#FFFFFF` white (page, text on dark)
- Supporting grays sampled: page mat `#7B7B7F`, canvas `#C9CACC` → `#DCDDDE`, pill gray `#C6C6C8`, empty tile `#B9B9BB`, text gray `#2B2B33`

Trader mapping: keep all. Teal = Buy actions / Optimizer → Price Optimizer. Green = Storyboarder → RFQ Creator. Amber/peach = Copywriter → Contract Writer. Gray = Visualizer → Stock Visualizer.

### B2. Fonts
- **UI + headings in PDF:** `Urbanist` — shown huge white 96px on gradient card, with full A-Z a-z specimen below, label “Fonts” 14px top-left. Geometric sans, clean, tall x-height. Bottom bars prove palette: black `#393939` bar left, white `#FFFFFF` bar right.
- **Canvas headline inside black card:** serif Didone/Romana italic-ish — `Engineered Comfort, Maximum Running Speed` white 14-18px centered. Keep serif for deal-ticket headline to preserve contrast.
- **Spec:** headings Urbanist 700-800, body Urbanist 400-500 15-18px, micro-labels 10-11px uppercase medium, pills 11-12px semibold.

Use Urbanist for your entire trader app (Google Fonts, free). Serif only for hero deal headline.

### B3. Shape / elevation language
- Everything rounded: image tiles 14-16px, center card 18-20px, pills 999px, AI prompt 18px, file cards 14px, monitor frame 12px.
- Soft shadows, never hard: center card `0 24px 60px rgba(0,0,0,.35)`, pills `0 8px 24px rgba(0,0,0,.25)`, glass `backdrop-filter: blur(20px)`.
- Glassmorphism: prompt card `rgba(200,200,210,.72) + blur 20px`, rainbow bottom edge 3px blue→pink→yellow→green.

---

## PART C — Dashboard UI, element by element (appears in all 8 renders, same layout)

### C1. Browser chrome (very top edge of mockup)
- macOS dots red/yellow/green 10px left, icons: layout, `< >`, center URL pill `orriso.com` light gray rounded-full 11px, right: info / share / + / fullscreen icons in faint circles.
- Trader version: keep identical, URL → `trade.yourcompany.com`, dots + nav unchanged. This sells “web SaaS” instantly.

### C2. Left brand block
- `✱ ORRISO` — asterisk-in-broken-circle logo 22px white on gray + wordmark 10px tracking-wide. Below: black circle `←` 32px + stacked micro-label `Back / Homebase` 9px gray-white.
- Trader version: same position. Logo → your mark (e.g. `◈ SHRIMPEX`), same size. Back button → `Back / Deal Desk`. Keep circle + two-line label.

### C3. Center filter pills (top center)
Four light pills `#CFCFCF`, 11px, format `SmallLabel newline BoldValue ∨`:
`Project / Vireel marketing ∨` `Create / Framework +` `Insert / Generation ∨` `Templates / Vireel banner ∨` + circular refresh `⟳`.
- Shrimp mapping (keep 4 pills + refresh, same style):
`Pond / Harvest Lot 12 ∨` `Create / Quote +` `Insert / Count Pricing ∨` `Templates / Sales Contract ∨`
Clicking opens dropdowns — critical for terms/rules: species + count (e.g. Vannamei 30/40, 40/50), form (IQF / Block, glaze %), payment (30% advance / CAD / LC at sight), delivery (farm-gate / processor-gate, reefer), tolerance (±2%), antibiotic/MPEDA-COA required toggle.

### C4. Right actions
- Two black pills `#1A1A1C` white 11px: `⤓ Load ∨` `↓ Save`. Below: mini toolbar pill gray: `↶ ↷ | 14% ∨ | ◐ ○ ○` (undo/redo, zoom, view modes).
- Trader: keep. Load = load deal template / past deal. Save = save draft deal. 14% = zoom of contract preview. Add third black pill if needed: `✓ Post Deal`.

### C5. Left asset rail (your harvest library)
- Far-left bleed cropped image (orange glow in PDF) — signals horizontal scroll.
- Tile 1: blurry team photo with white `✓` selected badge center.
- `Add image` black pill 10px overlapping + `⤢` expand circle 24px.
- Tile 2 (green): top-down soccer kick with light watermark.
- Tile 3 (B&W): runners legs.
- Shrimp: same 2x2 + bleed. Content → lot photos: pond harvest, Vannamei 40/50 sample tray, ice-box packing, processing plant intake. Selected tile = chosen harvest lot for quote. `Add image` → `Add lot photo / Lab COA`. Keep ✓ badge = primary photo.

### C6. Center hero black card (HERO — most important)
- Container: `#0A0A0B`, 16:9, radius 18px, centered, overlaps left/right rails.
- Top-left micro: `Vireel / AI AGENT APP` 8px (`Shrimp: LOT SH-2MT / DEAL TICKET`).
- Top-right micro: `Vireel` (`Shrimp: Count-linked`).
- Headline serif white centered: `Engineered Comfort, Maximum Running Speed` → Shrimp: e.g. `Vannamei 40/50 IQF, 2 MT Ready to Dispatch` — keep serif, 2 lines, centered. This is your deal title.
- `Aa Bb` tiny outline toggle below headline (font pair switch — keep for contract print styles).
- Floating top: black pill `T Typography T` breaking outside top edge → Shrimp: `T Contract Style T` (header/footer, GST, stamp).
- Second row floating: `☘ Color C` + `88` glowing hub + `✎ Pen Tool P` → Shrimp: `◈ Count C` (30/40 / 40/50 / 60/80), hub = AI actions, `✎ Terms P` (payment, penalty, MPEDA/EIA compliance).
- Background photo: 4 glowing blurred runners red/blue/white/orange, `blur(12px) + glow` — Shrimp: replace with blurred shrimp harvest / iced shrimp close-up on dark, same treatment. Keeps premium AI feel.
- Inline edit bar (dark translucent pill, 8px): `🟢 ✦ | Alex Brush ∨ | 16px ∨ | ● #FFFFFF | B U I T` → Shrimp: `🟢 ✦ | Urbanist ∨ | 16px ∨ | ● #111111 | B U I` — formats the contract PDF text. Keep green ✦ AI button left.

### C7. AI prompt glass card (overlaps bottom of black card)
- Glass `rgba(205,205,210,.78) blur 20px`, radius 18px, width ~80% of black card, `margin-top: -48px`.
- Top: 2-3 tiny thumbnails 32px rounded + `+` circle.
- Body 9px gray: `Replace the 'Running' font with a more creative serif font to make it more elegant...` + orange `|` caret.
- Bottom chips: `+ | ✦ | 🖼 Image | 🎬 Video` left, `🎙 | ➤ black send` right. Bottom edge rainbow: blue-pink-yellow-green 3px.
- Shrimp: identical component, new copy. Example prompt: `Price 2MT Vannamei 40/50 IQF @ ₹485/kg, 5% glaze, 30% advance, balance against lab COA, tolerance ±2%, reefer dispatch to processor in 2 days... |` Chips → `+ | ✦ | 📄 Contract | 🦐 Count`. Thumbnails → lab report PDF + harvest photo. Send generates draft quote/contract. This is your AI deal assistant.

### C8. Bottom-left AI Agent cluster
- Micro-label pill `AI Agent` gray on top edge.
- 2x2 buttons 11px white semibold radius 12px: `Storyboarder` green `#6BAE7A`, `Optimizer` blue `#2E86AB`, `Visualizer` light gray `#B9B9BB`, `Copywriter` peach `#E8A36E`.
- Shrimp mapping (same colors, rename):
`Harvest RFQ` green / `Price Optimizer` blue / `Cold-Stock Visualizer` gray / `Contract Writer` peach.
Each opens right-side panel / triggers AI: RFQ from pond stock, optimize margin vs count-wise mandi rate, visualize cold-store stock by count/species, draft sales contract with terms/rules.

### C9. Right asset rail
- Green match tile top, gray `+` empty tile center (`+` 16px in circle), red track tile partial bottom, far-right bleed portrait.
- Shrimp: `QC-passed harvest` photo top, `+ Add harvest` empty tile (click to add new farmer lot), `Awaiting lab` tile bottom. Same sizes. Empty tile is your “new lot” CTA — keep it.

### C10. Bottom-right Files cluster
- Label pill `Files Vireel` tiny on top.
- Two dark-gray cards `#8E8E92` radius 14px side-by-side:
  Left: stacked papers icon white + `Documents / 3 files` 10px.
  Right: colorful thumbnail + `Recent / 6 files` 10px.
- Shrimp: `Files SH-001` / `Documents / 3 files` (PO, lab COA + antibiotic report, e-way bill / reefer LR icons) + `Recent / 6 files` (last invoices). Click opens document drawer with versions, GST, MPEDA permits, signatures. Keep icons + counts literal.

### C11. Lifestyle framings (how PDF presents same UI 8 ways — copy for your pitch deck)
1. Straight flat (p.1) — for spec/handoff.
2. Monitor + left silhouette (p.2) — hero slide, human scale.
3. Tilted left-angled close-up (p.3) — dramatize left grid + black card.
4. 3/4 thin monitor (p.4) — shows depth/bezel.
5. Diagonal macro (p.5/7) — focus AI prompt + agent buttons.
6. Bottom macro (p.6) — focus rainbow edge + Documents/Recent.
7. Front monitor on stand (p.8) — clean product shot.
8. Fonts/colors card + phone in hand (p.9) — design system proof.

Use same 8 framings for your trader app screenshots in client proposal.

---

## PART D — Build checklist for your shrimp app (same design)

1. Shell: gray gradient canvas `#C9CACC→#E2E2E4`, top browser bar, left logo + Back Deal Desk, center 4 pills (Pond/Create/Insert/Templates), right Load/Save/zoom.
2. 3-column canvas: left harvest photos (2x2 + Add), center black deal ticket (serif title, Count/Terms pills, count toolbar, blurred shrimp harvest bg), right QC/empty tiles.
3. Overlapping glass AI deal assistant with Contract/Count chips + rainbow edge.
4. Bottom-left 4 AI buttons (green/blue/gray/peach) as above.
5. Bottom-right Files (Documents/Recent with counts).
6. Urbanist everywhere, serif only for deal title. Tokens from B1.
7. Terms/rules/regulations live in: `Terms P` pill, `Templates` pill, AI prompt, Files drawer. Must include: species (Vannamei / Black Tiger), count (30/40, 40/50, 60/80), form (IQF / Block, glaze %), qty + tolerance, price basis (₹/kg count-wise, WSP), payment (advance/CAD/LC/credit + interest), delivery + reefer cold-chain, lab QC + antibiotic-free + MPEDA/EIA/HACCP, penalty/arbitration, GST/e-way bill.
8. Responsive: desktop = full board above; tablet = stack rails below black card; mobile = use Rebound mobile layout (black card full-width, agent buttons bottom sheet, prompt sticky bottom).

---
*V4 — shrimp trader edition. Element-by-element from your PDF (text + 8 renders), mapped to shrimp. Tell me your company name + 1 sample deal (count, qty, ₹/kg, farmer → buyer) and I will fill all labels with real data in code.*
