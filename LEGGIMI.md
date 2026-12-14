# Dunk Coach

Consigli di formazione per Dunkest NBA Fantasy: quintetto, modulo, capitano, 6° uomo, panchina e tribuna,
in base alle proiezioni dei punti Dunkest (FPT) per ogni partita.

## Come è fatto

| Cartella | Cosa c'è |
|---|---|
| `pipeline/aggiorna.py` | Scarica i dati (ESPN), calcola gli FPT di ogni partita, le proiezioni e le giornate Dunkest, scrive `app/data.json` |
| `app/` | L'app per iPhone (web app installabile): `index.html`, `app.js`, `optimizer.js`, `style.css` |
| `test/` | Test dell'ottimizzatore (`node --test test/`) |
| `cache/` | Partite già scaricate (non si riscaricano) |

## Aggiornare i dati

```
python pipeline/aggiorna.py
```

La prima volta scarica tutte le partite della stagione in corso e della 2025-26 (circa 15 minuti), poi solo le nuove.
Su GitHub lo fa da solo tre volte al giorno (`.github/workflows/aggiorna.yml`).

## Verificare e tarare il modello

```
python pipeline/verifica.py          # misura l'errore dei pesi attuali
python pipeline/verifica.py --tara   # cerca i pesi migliori e li salva in pipeline/parametri.json
```

Ricostruisce il modello com'era ogni giorno passato, proietta chi è sceso in campo e confronta con i punti veri.
I pesi si scelgono sulla stagione 2025-26 e si controllano sulla 2026-27, che non viene usata per sceglierli.

Risultato attuale (2026-27, giocatori con almeno 15' previsti):

| | Errore tipico (RMSE) | Correlazione |
|---|---|---|
| Modello | ±10,2 FPT | 0,60 |
| Media stagionale | ±10,3 FPT | – |
| Modello conoscendo i minuti veri | ±8,9 FPT | – |

Cosa è risultato utile: forma recente (~20 partite), difesa avversaria sul ruolo, quote, compagni assenti.
Cosa non ha migliorato le stime ed è stato azzerato: storico contro la singola squadra, partite a senso unico,
back-to-back, fattore casa.

## Giornate e turni (automatici)

L'app non chiede più di scegliere le date: la giornata in corso e i suoi turni si calcolano da soli.

- Da Dunkest (`/api/stats/dunkest/week/rounds`) si legge solo **quanti turni** ha ogni giornata.
- Ogni turno è un giorno di partite (date USA), in ordine, saltando i giorni senza partite e la finale della NBA Cup.
- In una giornata **ogni squadra conta una volta**, con la sua prima partita: una partita tra due squadre che hanno
  già giocato non fa parte della giornata; se ne ha già giocato una sola, conta solo per l'altra
  (nell'app Dunkest è la squadra in grigio).
- **A riposo** (media stagionale nel T1, anche da infortunati, senza raddoppio da capitano) è solo una squadra
  che non gioca in nessun turno della giornata. Un infortunato la cui squadra gioca prende 0.

Regole verificate su tutte le giornate G1-G20 del 2026-27. A ogni aggiornamento lo script confronta il T1 dell'ultima
giornata giocata con i dati Dunkest: se non coincidono l'app mostra un avviso.

## Provare l'app sul PC

```
python -m http.server 8765 --directory app
```

poi apri http://localhost:8765

## Come si calcola la proiezione

Per ogni giocatore e partita:

1. **Base** = FPT al minuto (forma recente, mescolata con la stagione scorsa) × minuti previsti.
2. **Compagni assenti**: se mancano giocatori che stavano giocando, chi resta rende un po' di più.
3. **Difesa avversaria sul ruolo**: quanto i giocatori dello stesso ruolo fanno contro quella squadra
   rispetto alla loro media (corretto per il numero di partite).
4. **Quote**: punti previsti per la squadra dai bookmaker rispetto alla sua media.
5. **Disponibilità**: infortuni (Out 0%, Doubtful 25%, Questionable 50%, Day-To-Day 75%) e assenze recenti.
6. **Bonus**: +1 se parte in quintetto (probabilità), +5% × probabilità di vittoria.

I pesi sono in `pipeline/parametri.json` (tarati) e `DEFAULT` in `pipeline/modello.py`.

## Limiti

- I duelli diretti giocatore-contro-difensore non ci sono: l'unica fonte (NBA.com) blocca i download automatici.
- Le formazioni titolari ufficiali escono 30 minuti prima della palla a due: controllale prima di confermare.
