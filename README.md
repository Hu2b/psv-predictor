# PSV Poule

Een voorspel-app voor een kleine, besloten poule (max. 10 spelers): voorspel
de uitslagen van PSV-wedstrijden (Eredivisie + Champions League), verdien
punten en volg het klassement. Wedstrijden en (live)standen komen automatisch
binnen; een beheerder kan daarnaast handmatig wedstrijden en uitslagen beheren.

## Techniek

- **Frontend:** React 18 + Vite (single-page app, `src/`).
- **Backend:** serverless functions op Vercel (`api/`), geen apart framework.
- **Opslag:** Vercel KV / Upstash Redis, benaderd via de REST-API (`api/_kv.js`).
- **Externe data:** [football-data.org](https://www.football-data.org/) voor
  wedstrijden, live-standen en onderlinge duels.
- **E-mail:** [Resend](https://resend.com/) voor verificatie-, reset- en
  meldingsmails.
- **Hosting/cron:** Vercel (incl. een dagelijkse cron-job voor uitslagen).

## Puntentelling

Per wedstrijd (zie `api/_scoring.js`):

- Juiste toto (1 / gelijkspel / 2): **5 punten**
- Exact juiste eindstand: **nog eens 5 punten** (dus samen 10)
- Precies één juist scoregetal (thuis óf uit), zonder exacte stand: **2 punten**

Voorspellingen van andere spelers blijven verborgen tot de aftrap, of tot
iedereen heeft voorspeld, of tot de uitslag is vastgelegd — pas dan worden ze
"onthuld".

## Projectstructuur

```
api/         Serverless functions (endpoints) + gedeelde server-modules (_*.js)
src/         React-app: components, hooks en helpers (src/lib/)
shared/      Modules die zowel door api/ als src/ gebruikt worden
             (teamnamen/-logo's, competitienamen)
public/      Statische assets (icons, manifest, logo's)
```

Server-modules met een `_`-prefix (bijv. `_kv.js`, `_auth.js`, `_wedstrijden.js`)
zijn interne helpers, geen HTTP-endpoints.

### Belangrijkste endpoints

| Endpoint                | Doel                                                        |
|-------------------------|-------------------------------------------------------------|
| `GET  /api/fixtures`    | Alle PSV-wedstrijden (verwerkt en passant nieuwe uitslagen) |
| `GET  /api/livescore`   | Live-/eindstand van één wedstrijd                           |
| `GET  /api/h2h`         | Laatste onderlinge ontmoetingen                             |
| `GET  /api/opstelling`  | Opstellingen van beide ploegen (via ESPN, zie hieronder)    |
| `GET/POST /api/prediction` | Eigen voorspelling ophalen/opslaan (sessie vereist)      |
| `GET  /api/results`     | Klassement en verwerkte resultaten                          |
| `GET  /api/players`     | Publieke spelerslijst (id + naam)                           |
| `*    /api/auth`        | Registreren, inloggen, sessie, wachtwoord/e-mail beheren    |
| `*    /api/admin`       | Beheer van wedstrijden en uitslagen (beheerderssessie)      |
| `*    /api/admin-players` | Beheer van spelers (beheerderssessie + pincode)           |
| `GET  /api/cron-uitslagen` | Cron-vangnet dat uitslagen verwerkt (zie `vercel.json`)  |
| `GET  /api/cron-herinnering` | Herinnering voor de aftrap (externe tikker, zie hieronder) |

## Omgevingsvariabelen

Nodig in productie (Vercel → Project → Settings → Environment Variables):

| Variabele            | Verplicht | Doel                                                        |
|----------------------|-----------|-------------------------------------------------------------|
| `FOOTBALL_DATA_KEY`  | ja        | API-sleutel van football-data.org                           |
| `KV_REST_API_URL`    | ja        | REST-URL van Vercel KV / Upstash                            |
| `KV_REST_API_TOKEN`  | ja        | REST-token van Vercel KV / Upstash                          |
| `RESEND_API_KEY`     | ja        | API-sleutel voor het versturen van e-mail via Resend        |
| `RESEND_FROM_EMAIL`  | nee       | Afzender (standaard een resend.dev-adres)                   |
| `APP_BASE_URL`       | nee       | Basis-URL voor e-maillinks én de toegestane CORS-origin     |
| `ADMIN_EMAILS`       | nee       | Kommagescheiden lijst van beheerders-e-mailadressen         |
| `CRON_SECRET`        | aanbevolen| Beschermt beide cron-endpoints (Vercel stuurt 'm mee)       |
| `PSV_SEASON`         | nee       | Forceert een seizoen i.p.v. automatisch bepalen             |
| `TWILIO_ACCOUNT_SID` | nee       | Account SID uit de Twilio Console (zie hieronder)           |
| `TWILIO_AUTH_TOKEN`  | nee       | Auth Token uit de Twilio Console                            |
| `TWILIO_WHATSAPP_FROM` | nee     | De WhatsApp-afzender, bijv. `+14155238886`                  |
| `TWILIO_CONTENT_SID` | nee       | SID van het uitslagsjabloon (begint met `HX`)               |
| `TWILIO_CONTENT_SID_VOORSPELLINGEN` | nee | SID van het voorspellingensjabloon            |
| `TWILIO_CONTENT_SID_HERINNERING` | nee | SID van het herinneringssjabloon                 |

## Opstellingen

Opstellingen komen **niet** van football-data.org: die levert ze op ons
abonnement niet. Ze komen van de publieke JSON-endpoints van ESPN
(`site.api.espn.com`), die geen sleutel vragen.

Twee dingen om te weten:

- **De bronnen delen geen wedstrijd-id's.** De koppeling gebeurt op datum plus
  de twee teamnamen (`shared/espn.js`). Beide teams moeten kloppen, anders
  wordt er niets teruggegeven — liever geen opstelling dan die van de verkeerde
  wedstrijd. Het gevonden ESPN-id wordt bewaard, zodat die zoekslag maar één
  keer per wedstrijd nodig is.
- **ESPN is ongedocumenteerd en niet officieel voor hergebruik bedoeld.** Het
  kan zonder aankondiging veranderen. De app is daarop gebouwd: een mislukte
  aanroep geeft een lege opstelling terug, nooit een foutstatus, en het
  wedstrijdscherm blijft gewoon werken.

De link verschijnt in de app vanaf een dag voor de aftrap. Is de opstelling er
nog niet (clubs geven hem doorgaans ongeveer een uur van tevoren vrij), dan zegt
het blok dat; laat je het openstaan, dan verschijnt hij vanzelf.

Zolang het blok openstaat en de wedstrijd niet is afgelopen, wordt er elke
minuut bijgewerkt — vanaf twee uur voor de aftrap tot drie uur erna. Vóór de
aftrap om een late wijziging in de basis te zien, tijdens de wedstrijd om de
wissels binnen te krijgen: wie erin kwam voor wie, en in welke minuut. De cache
op de server is daarom kort tijdens de wedstrijd (45 seconden) en wat langer
daarbuiten (5 minuten).

Bij een gespeelde wedstrijd blijft het linkje staan om terug te kijken, met de
opstelling en alle wissels. Die verandert niet meer, dus hij wordt dan een maand
bewaard en kost na de eerste keer geen enkele aanroep meer. Levert ESPN niets,
dan wordt ook dát bewaard (zes uur), zodat een oude wedstrijd zonder opstelling
niet elke keer opnieuw wordt opgezocht — en dan zegt het blok dat de bron geen
opstelling heeft, in plaats van "nog niet bekend".

## Meldingen

Elke speler die meldingen aan heeft staan (Account → Meldingen) krijgt op drie
momenten bericht:

1. **Een half uur voor de aftrap** — alleen wie dan nog geen voorspelling heeft
   ingevuld. Met een knop die rechtstreeks naar die wedstrijd gaat, met de
   opstelling er al bij (`/w/{matchId}`). Afgevuurd vanuit
   `api/cron-herinnering.js`.
2. **Zodra iedereen heeft voorspeld** — op dat moment worden de voorspellingen
   in de app onthuld. Het bericht toont ieders voorspelling. Afgevuurd vanuit
   `api/prediction.js`, nadat de laatste voorspelling is opgeslagen.
3. **Na elke verwerkte uitslag** — met de eindstand, de voorspellingen en
   punten van alle deelnemers, en het nieuwe klassement.

> **Let op de categorie die Meta aan een sjabloon geeft.** Een eerdere versie
> van het voorspellingensjabloon ging van *Utility* naar *Marketing* omdat er
> een link naar de app in de tekst stond. Marketingberichten zijn per stuk
> duurder, vallen onder aparte limieten, en een ontvanger kan ze in WhatsApp
> apart uitzetten terwijl utility-berichten blijven komen.
>
> Een link in een **knop** helpt daar niet per se tegen: het herinneringssjabloon
> belandde met knop alsnog in Marketing. Waarschijnlijk telt vooral de aard van
> het bericht — Meta rekent een aansporing om iets te gaan doen tot Marketing,
> en alleen een melding over iets dat al loopt of al gebeurd is tot Utility. Dat
> het herinneringssjabloon Marketing is, is daarom een bewuste keuze: de knop is
> precies waar dat bericht voor bedoeld is. De andere twee zijn Utility en
> noemen geen adres. De e-mailversies linken altijd gewoon door.

**WhatsApp kan uit.** In het beheerscherm (Admin → Meldingen) staat een
aan/uit-knop. Die staat **standaard uit**: dan gaan alle meldingen per e-mail,
ook de proefberichten. Zo stuurt de app nooit ongemerkt WhatsApp-berichten, en
kun je het kanaal uitsluiten zonder in Vercel te hoeven rommelen. De stand
staat in KV onder `instellingen:whatsapp`.

Alle drie hebben hun eigen sjabloon en hun eigen slot in KV
(`notificatie:{matchId}`, `notificatie:voorspellingen:{matchId}` en
`notificatie:herinnering:{matchId}`), zodat een herberekening of een tweede
aanroep geen dubbel bericht oplevert.

### De tikker voor de herinnering

Vercel's eigen cron draait op het gratis abonnement maar één keer per dag; daar
red je "een half uur van tevoren" niet mee. `/api/cron-herinnering` wordt daarom
van buitenaf aangetikt, bij voorkeur elke 10 minuten:

```
https://psv-predictor.vercel.app/api/cron-herinnering
Authorization: Bearer <CRON_SECRET>
```

> **Let op bij het toevoegen van endpoints.** Elk bestand in `api/` dat niet
> met een liggend streepje begint, wordt door Vercel een aparte serverless
> functie — en op het gratis abonnement mogen dat er maar **twaalf**. Daar
> zitten we nu precies aan. Een dertiende laat de hele deploy mislukken (en dan
> blijft de vorige versie draaien, dus je merkt het pas als een nieuw endpoint
> 404 geeft). Hulpbestanden en tests horen daarom met `_` te beginnen.

Het endpoint zoekt zelf de wedstrijden die over 20 tot 40 minuten beginnen. Dat
venster is ruim genoeg dat een tikker van 10 minuten er altijd in valt, en het
slot in KV zorgt dat meerdere treffers toch één bericht opleveren. Vaker aantikken
mag; dan gaat er niets dubbel uit. Kan de tikker geen headers zetten, dan mag de
sleutel ook als `?secret=` mee — minder netjes, want een zoekparameter belandt in
logbestanden.

Het kanaal volgt vanzelf uit de instellingen:

- Zijn alle vier de `TWILIO_*`-variabelen gezet **en** heeft de speler een
  telefoonnummer ingevuld → **WhatsApp**.
- Anders → **e-mail** (via Resend).

### WhatsApp instellen (via Twilio)

De berichten lopen via **Twilio**, niet rechtstreeks via Meta. Om zelf een
WhatsApp Business Account aan te maken moet je bedrijfsportfolio door Meta's
beleidscontrole komen; voor een particulier zonder ingeschreven bedrijf loopt
dat vast op foutcode 2494070. Twilio is een door Meta erkende Business Solution
Provider en regelt die kant.

1. Een **Twilio-account** met saldo en een **WhatsApp-afzender**
   (Messaging → Senders → WhatsApp senders). Dat kan het gratis sandbox-nummer
   zijn om mee te testen, of een eigen nummer voor productie.
2. **Account SID** en **Auth Token** uit de Twilio Console →
   `TWILIO_ACCOUNT_SID` en `TWILIO_AUTH_TOKEN`.
3. Het afzendernummer → `TWILIO_WHATSAPP_FROM` (bijv. `+14155238886`; de app
   zet er zelf `whatsapp:` voor).
4. Een **goedgekeurd sjabloon**, bij Twilio een *Content Template*. Berichten
   die wij beginnen moeten een sjabloon gebruiken; vrije tekst mag alleen
   binnen 24 uur nadat de ontvanger zelf iets stuurde. Maak in de Content
   Template Builder een template van type *Text*, categorie *Utility*, met deze
   body:

```
⚽ De uitslag van {{1}} is verwerkt en de punten zijn bijgewerkt.

Eindstand: {{2}}

Dit had iedereen voorspeld, met de punten die dat opleverde:
{{3}}

🏆 Zo staat de poule er nu voor:
{{4}}

Bekijk het volledige overzicht in de app. Succes bij de volgende wedstrijd!
```

   De vaste tekst eromheen is er niet alleen voor de leesbaarheid: WhatsApp
   weigert een sjabloon met te veel variabelen voor zijn lengte ("too many
   variables for its length"). Een kalere versie met dezelfde vier variabelen
   werd daarop afgewezen.

   Dien hem in ter goedkeuring bij WhatsApp en zet de **ContentSid** (begint
   met `HX`) in `TWILIO_CONTENT_SID`.

De vier variabelen worden in deze volgorde gevuld:

1. de wedstrijd (`PSV Eindhoven – Ajax`)
2. de eindstand (`2-1`)
3. de voorspellingen en punten van alle deelnemers, op één regel
   (`Huub 2-1 (10 pt) · Niek 1-1 (0 pt)`)
4. het klassement, op één regel (`1. Huub 48 · 2. Niek 45`)

> Let op: een sjabloonvariabele mag géén regeleinde, tab of vier of meer spaties
> achter elkaar bevatten — vandaar dat het klassement op één regel staat. De app
> maakt elke variabele daar automatisch geschikt voor.

## Lokaal ontwikkelen

```bash
npm install
npm run dev          # start Vite op http://localhost:5173
```

`vite.config.js` proxyt `/api` naar `http://localhost:3000`; draai de API's
lokaal met `vercel dev` (Vercel CLI) als je de endpoints wilt aanroepen. Zet de
omgevingsvariabelen hierboven in een `.env`-bestand voor lokale runs.

## Testen

Unit-tests draaien op de ingebouwde testrunner van Node (geen extra
dependency):

```bash
npm test
```

De tests dekken de pure logica (`api/_scoring.js`, `shared/competities.js`,
`shared/teams.js`).

## Bouwen & deployen

```bash
npm run build        # productie-build naar dist/
```

Deployen gebeurt automatisch door Vercel bij een push naar `main`. De
GitHub Actions-workflow (`.github/workflows/ci.yml`) draait bij elke push en
pull request `npm test` en `npm run build`.
