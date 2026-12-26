import { kvGet, kvSet } from './_kv.js'
import { zoekVolgnummer, berekenEnSlaResultaatOp, herberekenAlleTotalen, haalAlleWedstrijden } from './_wedstrijden.js'
import { getPlayerById, alleGeverifieerdeSpelers } from './_players.js'
import { verifieerBeheerderSessie } from './_auth.js'
import { zetCors } from './_cors.js'
import { stuurTestMelding, whatsappStaatAan, zetWhatsapp } from './_notificaties.js'
import { whatsappInstellingen } from './_whatsapp.js'

async function slaHandmatigOp(wedstrijden) {
  await kvSet('admin:wedstrijden', wedstrijden)
}

export default async function handler(req, res) {
  zetCors(res)
  if (req.method === 'OPTIONS') return res.status(200).end()

  let body = req.body
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch (_) {} }
  const { action } = body || req.query

  // Alle acties op dit endpoint (lezen én schrijven) vereisen een geldige
  // sessie van een beheerder — voorkomt dat iemand die de URL raadt
  // wedstrijden/uitslagen kan wijzigen zonder ingelogd te zijn.
  const sessionToken = req.method === 'GET' ? req.query.sessionToken : body?.sessionToken
  const check = await verifieerBeheerderSessie(sessionToken)
  if (check.fout) return res.status(403).json({ error: check.fout })

  if (req.method === 'GET' && req.query.action === 'wedstrijden') {
    const wedstrijden = await kvGet('admin:wedstrijden') || []
    return res.status(200).json({ wedstrijden })
  }

  if (req.method === 'GET' && req.query.action === 'voorspellingen') {
    const { matchId } = req.query
    if (!matchId) return res.status(400).json({ error: 'matchId verplicht' })

    // ALLE geverifieerde spelers teruggeven (niet alleen wie al voorspeld
    // heeft), zodat de beheerder ook een voorspelling kan invoeren voor iemand
    // die (nog) niets heeft ingevuld.
    const spelers = await alleGeverifieerdeSpelers()
    const index = await kvGet(`predictionIndex:${matchId}`) || []
    const totaalSpelers = spelers.length
    const bestaandResultaat = await kvGet(`result:${matchId}`)

    // Zelfde onthul-regel als tussen spelers onderling (zie api/prediction.js):
    // pas zichtbaar zodra de aftraptijd voorbij is, óf iedereen heeft
    // voorspeld, óf de uitslag al is vastgelegd. Zonder dit zou de
    // beheerder (die zelf ook meespeelt) hier vroegtijdig ieders score
    // kunnen zien en zich daardoor kunnen laten beïnvloeden bij de eigen
    // voorspelling — vandaar dat de scores tot dat moment gemaskeerd worden.
    const alleWedstrijden = await haalAlleWedstrijden()
    const fixture = alleWedstrijden.find(f => String(f.matchId) === String(matchId))
    const kickoff = fixture?.datumISO ? new Date(fixture.datumISO).getTime() : null
    const kickoffVoorbij = kickoff ? Date.now() >= kickoff : false
    const iedereenVoorspeld = totaalSpelers > 0 && index.length >= totaalSpelers
    const onthuld = kickoffVoorbij || iedereenVoorspeld || !!bestaandResultaat

    const predicties = await Promise.all(spelers.map(async speler => {
      const pred = await kvGet(`prediction:${matchId}:${speler.id}`)
      // De beheerder is zelf ook speler en mag zijn EIGEN voorspelling altijd
      // zien (die heeft hij immers zelf al ingevuld) — alleen de scores van
      // ándere spelers blijven verborgen tot het onthul-moment.
      const isEigenVoorspelling = String(speler.id) === String(check.beheerder.id)
      const tonen = onthuld || isEigenVoorspelling
      return {
        playerId: speler.id,
        naam: speler.naam,
        heeftVoorspelling: !!pred,
        home: pred && tonen ? pred.home : null,
        away: pred && tonen ? pred.away : null,
        verborgen: !!pred && !tonen,
        doorBeheerder: !!pred?.doorBeheerder,
        confirmed: pred?.confirmed ?? false,
      }
    }))
    predicties.sort((a, b) => a.naam.localeCompare(b.naam))
    return res.status(200).json({ predicties, onthuld })
  }

  if (req.method === 'GET' && req.query.action === 'meldinginstellingen') {
    const wa = whatsappInstellingen()
    const aan = await whatsappStaatAan()
    return res.status(200).json({
      whatsapp: wa,
      whatsappAan: aan,
      // Het kanaal dat een melding NU zou gebruiken voor de beheerder zelf.
      // De schakelaar telt mee: staat die uit, dan is het gewoon e-mail.
      kanaalVoorJou: aan && wa.ingesteld && check.beheerder.telefoon ? 'whatsapp' : 'email',
      jouwTelefoon: check.beheerder.telefoon ? `+${check.beheerder.telefoon}` : null,
      jouwEmail: check.beheerder.email,
      meldingenAan: check.beheerder.notificaties !== false,
    })
  }

  // De schakelaar om WhatsApp aan of uit te zetten, zonder in Vercel te hoeven
  // rommelen. Staat hij uit, dan gaat alles per e-mail.
  if (req.method === 'POST' && action === 'zetWhatsapp') {
    const aan = await zetWhatsapp(body?.aan === true)
    return res.status(200).json({ success: true, whatsappAan: aan })
  }

  // Proefbericht naar de beheerder zelf. Geeft bij een fout de melding van
  // Twilio onverkort terug — dat is precies wat je nodig hebt om een verkeerd
  // token, een onbekende sjabloon-SID of een niet-aangemeld nummer te vinden.
  if (req.method === 'POST' && action === 'testMelding') {
    const soort = body?.soort || 'uitslag'
    try {
      // De herinnering gaat over de eerstvolgende wedstrijd; die zoeken we
      // hier op, want _notificaties.js mag _wedstrijden.js niet importeren.
      let fixture = null
      if (soort === 'herinnering') {
        const wedstrijden = await haalAlleWedstrijden()
        const nu = Date.now()
        fixture = wedstrijden
          .filter(w => w.datumISO && new Date(w.datumISO).getTime() > nu)
          .sort((a, b) => new Date(a.datumISO) - new Date(b.datumISO))[0] || null
      }

      const info = await stuurTestMelding(check.beheerder, { soort, fixture })
      return res.status(200).json({ success: true, ...info })
    } catch (e) {
      return res.status(200).json({
        success: false,
        soort,
        kanaal: whatsappInstellingen().ingesteld && check.beheerder.telefoon ? 'whatsapp' : 'email',
        error: e?.message || 'Onbekende fout',
      })
    }
  }

  if (req.method === 'POST' && action === 'toevoegen') {
    const { competitie, thuis, thuisNaam, uit, uitNaam, datum, datumISO } = body
    if (!competitie || !thuis || !uit || !datumISO) {
      return res.status(400).json({ error: 'competitie, thuis, uit en datumISO zijn verplicht' })
    }
    const wedstrijden = await kvGet('admin:wedstrijden') || []
    const matchId = `manual_${Date.now()}`
    const nieuw = {
      matchId, competitie,
      thuis, thuisNaam: thuisNaam || thuis,
      uit, uitNaam: uitNaam || uit,
      datum, datumISO,
      status: 'NS', uitslag: null,
      handmatig: true,
    }
    wedstrijden.push(nieuw)
    await slaHandmatigOp(wedstrijden)
    return res.status(200).json({ success: true, wedstrijd: nieuw })
  }

  if (req.method === 'POST' && action === 'wijzigen') {
    const { matchId, competitie, thuis, thuisNaam, uit, uitNaam, datum, datumISO } = body
    if (!matchId) return res.status(400).json({ error: 'matchId verplicht' })
    const wedstrijden = await kvGet('admin:wedstrijden') || []
    const idx = wedstrijden.findIndex(w => String(w.matchId) === String(matchId))
    if (idx === -1) return res.status(404).json({ error: 'Wedstrijd niet gevonden' })
    wedstrijden[idx] = {
      ...wedstrijden[idx],
      ...(competitie && { competitie }),
      ...(thuis && { thuis }),
      ...(thuisNaam && { thuisNaam }),
      ...(uit && { uit }),
      ...(uitNaam && { uitNaam }),
      ...(datum && { datum }),
      ...(datumISO && { datumISO }),
    }
    await slaHandmatigOp(wedstrijden)
    return res.status(200).json({ success: true, wedstrijd: wedstrijden[idx] })
  }

  if (req.method === 'POST' && action === 'verwijderen') {
    const { matchId } = body
    if (!matchId) return res.status(400).json({ error: 'matchId verplicht' })

    const wedstrijden = await kvGet('admin:wedstrijden') || []
    const nieuw = wedstrijden.filter(w => String(w.matchId) !== String(matchId))
    await slaHandmatigOp(nieuw)

    const vorigeResult = await kvGet(`result:${matchId}`)
    if (vorigeResult) {
      await kvSet(`result:${matchId}`, null)

      const index = await kvGet('results:index') || []
      const nieuweIndex = index.filter(id => String(id) !== String(matchId))
      await kvSet('results:index', nieuweIndex)
    }

    // Altijd volledig herberekenen (niet alleen wanneer deze wedstrijd zelf
    // al een resultaat had) — zo blijven ook de per-wedstrijd
    // "totaal"-momentopnames van de OVERIGE wedstrijden gegarandeerd
    // kloppend na elke verwijdering, zonder uitzonderingen.
    await herberekenAlleTotalen()

    const predictionIndex = await kvGet(`predictionIndex:${matchId}`) || []
    for (const playerId of predictionIndex) {
      await kvSet(`prediction:${matchId}:${playerId}`, null)
    }
    await kvSet(`predictionIndex:${matchId}`, null)

    return res.status(200).json({ success: true })
  }

  // Beheerder voert handmatig een voorspelling in (of wijzigt er een), ook ná
  // de aftrap. Er gelden bewust geen tijd-/onthul-restricties zoals bij een
  // gewone speler: dit is juist bedoeld om een telefonisch doorgegeven of
  // vergeten voorspelling alsnog vast te leggen. De voorspelling wordt
  // gemarkeerd met doorBeheerder, zodat op het wedstrijdscherm zichtbaar is
  // dat de beheerder 'm heeft ingevoerd of gewijzigd.
  if (req.method === 'POST' && action === 'zetVoorspelling') {
    const { matchId, playerId, home, away } = body
    if (!matchId || !playerId) return res.status(400).json({ error: 'matchId en playerId verplicht' })
    const h = parseInt(home, 10)
    const a = parseInt(away, 10)
    if (!Number.isInteger(h) || !Number.isInteger(a) || h < 0 || a < 0 || h > 99 || a > 99) {
      return res.status(400).json({ error: 'Ongeldige score' })
    }

    const doelSpeler = await getPlayerById(playerId)
    if (!doelSpeler) return res.status(404).json({ error: 'Speler niet gevonden' })

    const prediction = {
      matchId, playerId,
      home: h, away: a,
      confirmed: true,
      timestamp: new Date().toISOString(),
      doorBeheerder: true,
      bewerktOp: new Date().toISOString(),
      bewerktDoor: check.beheerder.naam,
    }
    await kvSet(`prediction:${matchId}:${playerId}`, prediction)

    const index = await kvGet(`predictionIndex:${matchId}`) || []
    if (!index.includes(playerId)) {
      index.push(playerId)
      await kvSet(`predictionIndex:${matchId}`, index)
    }

    // Was de uitslag al verwerkt? Dan de punten opnieuw berekenen met deze
    // (nieuwe of gewijzigde) voorspelling, via dezelfde centrale functie als
    // de automatische verwerking gebruikt.
    const vorigeResult = await kvGet(`result:${matchId}`)
    if (vorigeResult) {
      await berekenEnSlaResultaatOp({
        matchId: vorigeResult.matchId,
        volgnummer: vorigeResult.volgnummer,
        datumISO: vorigeResult.datumISO,
        datum: vorigeResult.datum,
        competitie: vorigeResult.competitie,
        thuis: vorigeResult.thuis,
        uit: vorigeResult.uit,
      }, vorigeResult.uitslag)
    }

    return res.status(200).json({ success: true, prediction })
  }

  if (req.method === 'POST' && action === 'verwijderVoorspelling') {
    const { matchId, playerId } = body
    if (!matchId) return res.status(400).json({ error: 'matchId verplicht' })

    const predictionIndex = await kvGet(`predictionIndex:${matchId}`) || []
    const teVerwijderen = playerId ? [playerId] : predictionIndex

    for (const id of teVerwijderen) {
      await kvSet(`prediction:${matchId}:${id}`, null)
    }
    const nieuweIndex = predictionIndex.filter(id => !teVerwijderen.includes(id))
    await kvSet(`predictionIndex:${matchId}`, nieuweIndex)

    // Was de wedstrijd al verwerkt? Dan alles herberekenen via dezelfde
    // centrale functie als de automatische verwerking gebruikt.
    const vorigeResult = await kvGet(`result:${matchId}`)
    if (vorigeResult) {
      await berekenEnSlaResultaatOp({
        matchId: vorigeResult.matchId,
        volgnummer: vorigeResult.volgnummer,
        datumISO: vorigeResult.datumISO,
        datum: vorigeResult.datum,
        competitie: vorigeResult.competitie,
        thuis: vorigeResult.thuis,
        uit: vorigeResult.uit,
      }, vorigeResult.uitslag)
    }

    return res.status(200).json({ success: true })
  }

  if (req.method === 'POST' && action === 'uitslag') {
    const { matchId, homeScore, awayScore, matchInfo } = body
    if (!matchId || homeScore === undefined || awayScore === undefined) {
      return res.status(400).json({ error: 'matchId, homeScore en awayScore verplicht' })
    }
    const uitslag = { home: parseInt(homeScore), away: parseInt(awayScore) }
    const volgnummer = await zoekVolgnummer(matchId)

    const result = await berekenEnSlaResultaatOp({
      matchId,
      volgnummer,
      datumISO: matchInfo?.datumISO || new Date().toISOString(),
      datum: matchInfo?.datum || '',
      competitie: matchInfo?.competitie || '',
      thuis: matchInfo?.thuis || '',
      uit: matchInfo?.uit || '',
    }, uitslag, { bron: 'handmatig' })

    const wedstrijden = await kvGet('admin:wedstrijden') || []
    const idx = wedstrijden.findIndex(w => String(w.matchId) === String(matchId))
    if (idx !== -1) {
      wedstrijden[idx].uitslag = uitslag
      wedstrijden[idx].status = 'FT'
      await slaHandmatigOp(wedstrijden)
    }

    return res.status(200).json({ success: true, result, totals: result.totalen, punten: result.punten })
  }

  // Herberekent een AL verwerkte wedstrijd opnieuw, met de HUIDIGE
  // spelerslijst en voorspellingen — handig als een speler zich pas ná het
  // verwerken van de uitslag heeft aangemeld/geverifieerd, of als een
  // voorspelling nog is bijgewerkt. Gebruikt dezelfde uitslag die al was
  // vastgelegd, dus de score hoeft niet opnieuw te worden ingetypt.
  if (req.method === 'POST' && action === 'herberekenen') {
    const { matchId } = body
    if (!matchId) return res.status(400).json({ error: 'matchId verplicht' })

    const bestaandResultaat = await kvGet(`result:${matchId}`)
    if (!bestaandResultaat) return res.status(404).json({ error: 'Deze wedstrijd heeft nog geen uitslag' })

    // thuis/uit verversen vanuit de actuele wedstrijdenlijst i.p.v. de
    // bevroren waarde te hergebruiken — zo corrigeert "Herbereken" ook
    // meteen een verouderde teamafkorting (bijv. na een verbetering in
    // shared/teams.js), in plaats van 'm voor altijd te laten hangen.
    const actueleWedstrijden = await haalAlleWedstrijden()
    const actueel = actueleWedstrijden.find(f => String(f.matchId) === String(matchId))

    const result = await berekenEnSlaResultaatOp({
      matchId: bestaandResultaat.matchId,
      volgnummer: bestaandResultaat.volgnummer,
      datumISO: bestaandResultaat.datumISO,
      datum: bestaandResultaat.datum,
      competitie: bestaandResultaat.competitie,
      thuis: actueel?.thuis || bestaandResultaat.thuis,
      uit: actueel?.uit || bestaandResultaat.uit,
    }, bestaandResultaat.uitslag)

    return res.status(200).json({ success: true, result, totals: result.totalen, punten: result.punten })
  }

  // Verwijdert een al vastgelegde uitslag weer volledig — kan ook nog nadat
  // de wedstrijd al begonnen/afgelopen is, zodat een beheerder een fout
  // altijd kan corrigeren. De voorspellingen van spelers blijven gewoon
  // staan; alleen de uitslag en de daaraan toegekende punten verdwijnen.
  if (req.method === 'POST' && action === 'verwijderUitslag') {
    const { matchId } = body
    if (!matchId) return res.status(400).json({ error: 'matchId verplicht' })

    const bestaandResultaat = await kvGet(`result:${matchId}`)
    if (!bestaandResultaat) return res.status(404).json({ error: 'Deze wedstrijd heeft nog geen uitslag' })

    await kvSet(`result:${matchId}`, null)
    const index = await kvGet('results:index') || []
    const nieuweIndex = index.filter(id => String(id) !== String(matchId))
    await kvSet('results:index', nieuweIndex)
    await herberekenAlleTotalen()

    // Bij een handmatig toegevoegde wedstrijd ook de uitslag/status in de
    // lijst zelf resetten (de wedstrijd zelf blijft gewoon bestaan).
    const wedstrijden = await kvGet('admin:wedstrijden') || []
    const idx = wedstrijden.findIndex(w => String(w.matchId) === String(matchId))
    if (idx !== -1) {
      wedstrijden[idx].uitslag = null
      wedstrijden[idx].status = 'NS'
      await slaHandmatigOp(wedstrijden)
    }

    return res.status(200).json({ success: true })
  }

  return res.status(400).json({ error: 'Onbekende actie' })
}
