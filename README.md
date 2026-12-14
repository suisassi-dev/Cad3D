# Sagoma — CAD minimale per iPad

Web app (PWA) di modellazione 3D per il design, pensata per **iPad + Apple Pencil**, che funziona **offline**.
Ispirata al flusso schizzo → solido di Shapr3D, uMake, SketchUp e SolidCraft, ma ridotta all'essenziale:
disegni con la Pencil, tocchi una regione, la tiri su. Tutto il resto sta in un pannello contestuale.

## Funzioni

| Area | Cosa fa |
|---|---|
| **Disegno con Pencil** | Matita smart con riconoscimento forme (linea, rettangolo, cerchio, poligono, curva morbida), linea, rettangolo, cerchio, poligono regolare, gomma. Aggancio a griglia ed estremi, quote live, hover della Pencil (iPad Pro). |
| **Piani di schizzo automatici** | Si disegna sul piano scelto (Terra / Fronte / Lato) oppure **direttamente su qualsiasi faccia**: il piano si crea da solo. |
| **Modifica curve** | Trascina i punti, tocca la curva per aggiungerne, tieni premuto per eliminarli. I vertici condivisi restano collegati. Diametro / larghezza / altezza / lunghezza numerici, raccordi (fillet) per angolo o su tutti, spline ↔ spigoli, semplifica, linee di costruzione. |
| **Solidi** | Estrusione (anche simmetrica, passante, con smusso dei bordi), **push/pull di facce**, rivoluzione (asse sul bordo del profilo o sugli assi), primitive (cubo, cilindro, sfera, cono, toro, tubo). |
| **Booleane** | Unisci, sottrai, interseca con motore **manifold-3d** (risultati sempre chiusi); estrudendo verso l'interno di una faccia si ottiene direttamente un taglio. |
| **Organizzazione** | Gruppi, duplica, specchia (su origine o centro), serie lineare e polare, dividi con piano, dimensioni numeriche, colori, pannello oggetti con visibilità e rinomina. |
| **Import** | SVG, PDF (vettori + pagina come riferimento per ricalcare), OBJ, GLB/glTF, immagini PNG/JPG come riferimento. |
| **Export** | STL (stampa 3D), OBJ+MTL (n-gon, materiali), **FBX binario** (Blender/Maya), **STEP AP214** B-rep (Fusion, Shapr3D, FreeCAD…), GLB. |
| **Progetto** | Annulla/ripeti illimitato, salvataggio automatico locale, file di progetto `.sagoma`. |

Unità: **millimetri**. FBX con UnitScale corretta (in Blender un cubo da 40 mm misura 0,04 m); GLB in metri.

## Gesti

- **Apple Pencil** → usa lo strumento attivo
- **1 dito** → ruota la vista · **2 dita** → sposta e zoom
- **Tocco con 2 dita** → annulla · **con 3 dita** → ripeti
- **Tocco con 1 dito** → seleziona (strumento Seleziona) o sceglie una regione (Estrudi/Rivoluzione)
- Le maniglie (punti curva, freccia di estrusione, gizmo) si possono trascinare anche col dito
- Impostazioni → "Disegna anche con le dita" se non si usa la Pencil

Tastiera (Magic Keyboard): ⌘Z / ⇧⌘Z, ⌘D duplica, Canc elimina, Invio applica, Esc annulla,
V P L R C E M X G per gli strumenti.

## Flusso tipico (3 passaggi)

1. **Matita**: disegna un contorno chiuso (rettangolo, cerchio, profilo libero) sul piano o su una faccia.
2. **Estrudi**: tocca la regione e trascina la Pencil — verso l'esterno aggiunge, verso l'interno taglia.
3. **Menu Sagoma → Esporta** nel formato che serve (su iPad si apre il foglio di condivisione: *Salva su File*, AirDrop…).

## Pubblicare su GitHub Pages e installare sull'iPad

1. Crea un repository su GitHub (es. `sagoma`) e carica **tutto il contenuto di questa cartella**
   (dalla pagina del repo: *Add file → Upload files*, trascina i file e le cartelle, *Commit*).
2. *Settings → Pages* → **Source: Deploy from a branch** → branch `main`, cartella `/ (root)` → *Save*.
3. Dopo un minuto l'app è su `https://<tuo-utente>.github.io/sagoma/`.
4. Sull'iPad aprila in **Safari** → pulsante *Condividi* → **Aggiungi alla schermata Home**.
   Al primo avvio il service worker mette in cache tutto: da lì in poi funziona **anche senza rete**.

Per aggiornare: carica i nuovi file; l'app si aggiorna da sola alla riapertura successiva con rete.

## Sviluppo

```bash
npm install
npm run build      # crea dist/, sw.js, copia pdf.worker e manifold.wasm
npm run serve      # http://localhost:8765
```

Struttura:

```
index.html            interfaccia e stile
src/main.js           stato, strumenti, input Pencil/touch, pannelli, storico, I/O
src/sketch.js         curve 2D, tassellazione, raccordi, riconoscimento forme, regioni
src/model.js          estrusione, rivoluzione, booleane (manifold + fallback), pulizia mesh, facce planari
src/io.js             import SVG/PDF/OBJ/GLB, export OBJ/STL/GLB, writer FBX binario e STEP B-rep
src/viewport.js       renderer three.js, camera, griglia
src/sw.template.js    service worker offline
dist/                 build pronta (committata, così Pages non richiede passaggi di build)
```

## Limiti noti (v1)

- Le superfici curve sono sfaccettate: lo STEP esporta un **B-rep a facce planari** (solidi validi, facce piane unite), non NURBS esatte.
- Niente vincoli parametrici tra curve né storico parametrico modificabile (l'annulla però è illimitato).
- Niente fillet 3D sugli spigoli dei solidi: si usano i raccordi nello schizzo o lo smusso in estrusione.

## Licenze

Codice dell'app: MIT. Librerie incluse nella build: three.js (MIT), three-bvh-csg e three-mesh-bvh (MIT),
manifold-3d (Apache-2.0), PDF.js (Apache-2.0).
