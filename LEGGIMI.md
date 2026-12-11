# Dunk Coach

Consigli di formazione per Dunkest NBA Fantasy: quintetto, modulo, capitano, 6° uomo, panchina e tribuna,
in base alle proiezioni dei punti Dunkest (FPT) per ogni partita.

## Come è fatto

| Cartella | Cosa c'è |
|---|---|
| `pipeline/aggiorna.py` | Scarica i dati (ESPN), calcola gli FPT di ogni partita e le proiezioni, scrive `app/data.json` |
| `app/` | L'app per iPhone (web app installabile): `index.html`, `app.js`, `optimizer.js`, `style.css` |
| `test/` | Test dell'ottimizzatore (`node --test test/`) |
| `cache/` | Partite già scaricate (non si riscaricano) |

## Aggiornare i dati

```
python pipeline/aggiorna.py
```

La prima volta scarica tutte le partite della stagione (qualche minuto), poi solo le nuove.
Con `--storico` scarica anche la stagione 2025-26, per avere più partite nello storico contro le singole squadre.

## Provare l'app sul PC

```
python -m http.server 8765 --directory app
```

poi apri http://localhost:8765

## Come si calcola la proiezione

Per ogni giocatore e partita:

1. **Base** = FPT al minuto (pesando di più le ultime ~10 partite) × minuti previsti (ultime partite).
2. **Difesa avversaria sul ruolo**: quanto i giocatori dello stesso ruolo fanno contro quella squadra
   rispetto alla loro media (corretto per il numero di partite).
3. **Quote**: punti previsti per la squadra dai bookmaker rispetto alla sua media.
4. **Storico contro quella squadra**: peso basso, massimo ±12%.
5. **Partita a senso unico**: se lo scarto atteso è alto, i titolari giocano meno.
6. **Disponibilità**: infortuni (Out 0%, Doubtful 25%, Questionable 50%, Day-To-Day 75%) e assenze recenti.
7. **Bonus**: +1 se parte in quintetto (probabilità), +5% × probabilità di vittoria.

Tutti i pesi sono in `P` all'inizio di `pipeline/aggiorna.py`.

## Limiti attuali

- Le stoppate subite (−0,5) non sono nei box score ESPN: sono ignorate (incidono pochissimo).
- I duelli diretti giocatore-contro-difensore non ci sono ancora: è il prossimo passo.
