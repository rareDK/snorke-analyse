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

## Begrænsninger
- Android kan sætte browseren på pause, hvis skærmen slukker. Derfor bruges Wake Lock, og appen registrerer afbrydelser og viser dem i rapporten.
- dB er relative til baggrundsstøjen i rummet, ikke kalibrerede dB(A).
- Ikke medicinsk udstyr. Ved vejrtrækningspauser, gisp eller udtalt dagtræthed: tal med lægen om søvnapnø.

## Udvikling
```
python3 -m http.server 8000   # åbn http://localhost:8000
npm test                      # tester worklet + detektor på syntetisk lyd
```
Mikrofon kræver https (eller localhost). Hæv `CACHE`-versionen i `sw.js` ved ændringer.

## Hosting
`.github/workflows/pages.yml` udgiver til GitHub Pages ved push til `main`. Pages fra et **privat** repo kræver GitHub Pro/Team; ellers kan mappen hostes på fx Cloudflare Pages eller Netlify (gratis, https).
