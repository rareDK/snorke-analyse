# Snorke-analyse

Web-app (PWA) der optager lyden om natten, finder snorken og viser en rapport. Al lyd og analyse bliver på telefonen – intet sendes til en server.

## Sådan bruges den
1. Åbn appen i Chrome på Android og vælg **Tilføj til startskærm** (installeres som web-app, ikke fra ukendte kilder).
2. Sæt telefonen til opladning på natbordet, mikrofonen mod dig, ½–1 m fra hovedet.
3. Tryk **Start nat**. Skærmen holdes tændt men sort. Lad appen være åben.
4. Om morgenen: **Stop og se resultat**. Lyt til klippene og marker ✓/✗, så du kan se, om følsomheden skal justeres.

## Sådan virker detektionen
- `worklet.js` (AudioWorklet) regner for hvert 50 ms: lydstyrke, energi i båndet 70–450 Hz og nulgennemgange, og nedsampler lyden til 16 kHz.
- `detector.js` lærer baggrundsstøjen de første 3 sekunder og følger den hen over natten. Lyde mere end *følsomhed* dB over baggrunden bliver til hændelser.
- En hændelse tæller som snork, hvis den varer 0,25–4 s, og mindst 45 % af energien ligger under 450 Hz. Sus, bank, bipper og lange lyde (> 6 s) frasorteres.
- Browserens støjreduktion og automatiske lydstyrke er slået fra, da de ellers fjerner netop snorken.

## Mulige vejrtrækningspauser (apnø-mønster)
Appen leder efter det klassiske mønster: snorken → **mindst 10 s stilhed** → gisp/snøft eller snorken igen.
- Der skal være mindst 3 snork inden for 45 s før stilheden.
- Stilheden skal være ægte: ingen andre lyde, og svag lyd (> 4 dB over baggrunden) højst 20 % af tiden. Ellers trækker du vejret stille.
- Stilhed over 120 s tælles ikke (så er snorken bare stoppet).
- **Tydelig** pause: den slutter med en lyd på 0,3–6 s, der er mindst 3 dB kraftigere end de typiske snork lige før. Stilhed der slutter med svag raslen (fx en vending) tælles ikke.
- Rapporten viser tydelige pauser pr. time, længste pause, røde markeringer på grafen og lydklip af hver pause (op til 45 s), så du selv kan lytte.

Vejledende niveauer (tydelige pauser pr. time, efter mindst 3 timers optagelse): under 5 = få, 5–15 = en del, over 15 = mange. Det er **ikke** et AHI-tal og ikke en diagnose: appen kan ikke måle ilt og ser kun pauser midt i snorken. Ved mange pauser eller træthed om dagen: bed lægen om en søvnregistrering.

## Begrænsninger
- Android kan sætte browseren på pause, hvis skærmen slukker. Derfor bruges Wake Lock, og appen registrerer afbrydelser og viser dem i rapporten.
- dB er relative til baggrundsstøjen i rummet, ikke kalibrerede dB(A).
- Ikke medicinsk udstyr. Ved vejrtrækningspauser, gisp eller udtalt dagtræthed: tal med lægen om søvnapnø.

## Versioner
Versionen står øverst i appen, fx `v1.3.0 · b8bbabc 27.11 22:05` (version · commit · udgivelsestidspunkt).
- **1.6.0** – snorken gemmes som 20-sek perioder (ikke klip hvert 4. sek); støjstumper < 0,2 s filtreres; ét snork deles ikke længere i to
- **1.5.2** – opdateringer slår igennem med det samme (ingen 10-minutters cache); appen genindlæser selv ved ny version
- **1.5.1** – nætter optaget før 1.4.0 genberegnes automatisk med den rettede pause-logik; forkerte pause-klip fjernes
- **1.5.0** – mærker pr. nat (forkølet, alkohol, sidelejet, egne m.m.) og sammenligning i historikken
- **1.4.0** – rettet: pauser tælles kun ved ægte stilhed (ingen andre lyde og ingen svag vejrtrækning i pausen). Nat 1 gik fra 137 til 3 svage pauser
- **1.3.0** – versionsvisning; automatisk ny offline-cache ved hver udgivelse
- **1.2.0** – OLED-natskærm (fuldskærm, dæmpet flyttende ur), Samsung-guide
- **1.1.0** – mulige vejrtrækningspauser (apnø-mønster) med klip og rapport
- **1.0.0** – optagelse, snorkedetektion, rapport, lydklip, historik

Hæv `VERSION` i `app.js` og tilføj en linje her ved hver ændring.

## Udvikling
```
python3 -m http.server 8000   # åbn http://localhost:8000
npm test                      # tester worklet + detektor på syntetisk lyd
```
Mikrofon kræver https (eller localhost). Cachen i `sw.js` skifter automatisk ved hver udgivelse.

## Hosting
`.github/workflows/pages.yml` udgiver til GitHub Pages ved push til `main`. Pages fra et **privat** repo kræver GitHub Pro/Team; ellers kan mappen hostes på fx Cloudflare Pages eller Netlify (gratis, https).
