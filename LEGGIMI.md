# Dunk Coach

Consigli di formazione per Dunkest NBA Fantasy: quintetto, modulo, capitano, 6° uomo, panchina e tribuna,
in base alle proiezioni dei punti Dunkest (FPT) per ogni partita.

## Come è fatto

| Cartella | Cosa c'è |
|---|---|
| `pipeline/aggiorna.py` | Scarica i dati (ESPN), calcola gli FPT di ogni partita e le proiezioni, scrive `app/data.json` |
| `app/` | L'app per iPhone (web app installabile): `index.html`, `app.js`, `optimizer.js`, `style.css` |
| `app/globale.js`, `app/mercato.js` | Sezione **Globale**: campionato contro tutti, con crediti, allenatore e scambi |
| `pipeline/crediti.py`, `pipeline/allenatori.py` | Quotazioni Dunkest dei giocatori e punti attesi degli allenatori |
| `pipeline/notifiche.py` | Avvisi infortuni sul telefono (ntfy), ogni 15 minuti (`.github/workflows/notifiche.yml`) |
| `test/` | Test dell'ottimizzatore (`node --test test/*.mjs`) e degli avvisi (`python -m unittest discover test`) |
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

## Campionato globale

In alto si passa da **Amici** a **Globale**; le due squadre sono separate. Regole diverse: 10 giocatori e un allenatore,
niente tribuna, capitano ×1,5, massimo 3 della stessa squadra NBA, crediti e −5 punti per ogni scambio.

- **Mercato** cerca gli scambi che danno più punti nelle prossime giornate, tolto il malus e dentro i crediti (`planTrades`).
- Quotazioni e ruoli dei giocatori arrivano da Dunkest. I prezzi degli **allenatori** non sono pubblici: si scrivono nella scheda
  Squadra, insieme ai crediti rimasti. Restano salvati solo sul telefono.
- Il voto atteso dell'allenatore viene dalle quote (o dalla forza delle squadre): sulle prime 491 partite 2026-27
  la media prevista è 4,5 punti e quella vera 4,5.

## Notifiche infortuni

Se un giocatore della formazione schierata finisce Out, Doubtful o Day-To-Day e la sua squadra gioca nelle
prossime 36 ore, arriva una notifica sul telefono con l'app gratuita **ntfy**. Arriva di nuovo se lo stato
cambia, se esce dalla lista infortuni e, se è ancora in dubbio, circa un'ora prima della palla a due.
Quando possibile propone il cambio (stesso ruolo, in panchina, che gioca e non è fuori).

Configurazione: `pipeline/notifiche.json` contiene il canale ntfy e la rosa da controllare
(`{"canale": "dunkcoach-...", "rosa": [{pid, name, team, role}], "formazione": {...}}`; la formazione è facoltativa).
Il repository è pubblico, quindi il canale si vede; per nasconderlo si può usare il secret `NTFY_TOPIC`, che ha la precedenza.
Sull'iPhone basta installare ntfy e iscriversi al canale (l'app lo mostra in Regole → Notifiche).

ntfy.sh non accetta messaggi spediti da una pagina web, quindi l'app non può mandare la rosa da sola:
in Regole → Notifiche avvisa se la tua rosa è diversa da quella controllata e la fa copiare per aggiornare il file.
Senza formazione si controllano tutti i giocatori della rosa, con un solo avviso per ogni cambio di stato.
Ogni 15 minuti, dalle 13 alle 5 italiane, GitHub controlla la lista infortuni ESPN (può partire con qualche minuto di ritardo).
Messaggio di prova: `python pipeline/notifiche.py --messaggio "ciao"`.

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
