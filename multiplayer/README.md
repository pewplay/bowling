# Multiplayer online di PewPlay

Modulo comune a tutti i giochi PewPlay per giocare online, **senza chat**:

- **Play with a friend**: crei una partita e condividi un codice di 6 caratteri.
- **Join with a code**: entri nella partita di un amico.
- **Quick match**: partita pubblica, aspetti il prossimo giocatore che sceglie la stessa opzione.

Lobby e stanze passano dal progetto Firebase **`pewplay-multiplayer`** (Realtime Database in Europa, `europe-west1`), condiviso da tutti i giochi. Ogni gioco ha il suo spazio separato: `rooms/<nome-repo>/…` e `queue/<nome-repo>/…`.

## Quando usarlo

**Giochi 1 contro 1: sempre tre modi.** Ogni gioco che si può giocare in due, uno contro l'altro (sport, giochi da tavolo, carte, duelli, a turni o in tempo reale), deve offrire **sempre**:
1. **vs Computer** (con livelli), se il gioco lo permette;
2. **2 giocatori in locale** sullo stesso dispositivo: metà schermo ciascuno o tastiere diverse nei giochi in tempo reale; a turni passando il dispositivo nei giochi a turni. Se ci sono carte o informazioni nascoste, tra un turno e l'altro mostra una schermata "Pass to Player 2" che copre il tavolo finché il giocatore non tocca "I'm ready";
3. **Online** con il modulo comune `multiplayer/`: partita con **codice** da condividere, **entra con un codice** e **partita pubblica** (Quick match). La lobby `PewPlayLobby.open` le offre già tutte e tre.

Nella schermata iniziale sono tre schede separate ("vs Computer", "2 players", "Online"). Vale anche se nel file di stato `multiplayer` è `false`. In `game.json`: `"playMode": "Both"`, tag `"multiplayer"` e una FAQ sul gioco online e una sul gioco in due sullo stesso dispositivo.

Vale anche per i giochi da soli che hanno una sfida naturale (vedi "Giochi per due" nel `README.md` del template; esempio `snake`: scheda Solo più le tre schede per due).

Per i giochi a passi su griglia (serpenti, labirinti): l'host fa avanzare la partita e manda lo stato a ogni passo (più un battito per il ping); l'altro manda solo le svolte come messaggi affidabili e fa scivolare le teste fino al passo successivo usando la fase del passo ricevuta più metà del ping. Esempio: `snake`.

Per i giochi a turni: l'host tiene lo stato completo (mazzo, mani) e controlla ogni mossa; l'altro manda solo la mossa (`sendDirect(..., { reliable: true })` o `send`); l'host rimanda il tavolo con un numero crescente. Una mossa che arriva durante un'animazione va messa in coda, non scartata. Battito ogni 2 s (`setMine`) perché a turno fermo non passa nient'altro: "Waiting for your rival" dopo ~9 s, fine dopo ~30 s. Esempio: `scopa`.

## File

| File | Cosa fa |
|---|---|
| `firebase-config.js` | configurazione web del progetto (uguale per tutti i giochi) |
| `pewplay-mp.js` | il motore: stanze, coda pubblica, stato condiviso, eventi, pulizia |
| `pewplay-lobby.js` | la schermata standard con le tre scelte (facoltativa ma consigliata) |
| `pewplay-net.js` | **obbligatorio nei giochi in tempo reale**: orario e numero dei messaggi, scarto degli orologi, età, invio a ritmo fisso, jitter/persi, ping, riquadro di rete, sonde per le prove (vedi "Giochi in tempo reale") |
| `database.rules.json` | le regole di sicurezza del database (già pubblicate sul progetto) |

## Usarlo in un gioco

Copia la cartella `multiplayer/` nel repo del gioco, poi in `index.html` **prima** di `game.js`:

```html
<script src="multiplayer/firebase-config.js"></script>
<script src="multiplayer/pewplay-mp.js"></script>
<script src="multiplayer/pewplay-lobby.js"></script>
<script src="multiplayer/pewplay-net.js"></script>   <!-- solo nei giochi in tempo reale -->
<script src="game.js"></script>
```

In `game.js`:

```js
onlineButton.addEventListener('click', () => {
  PewPlayLobby.open({
    game: 'mio-gioco',          // = nome del repo, in minuscolo
    max: 2,                     // giocatori per partita (2–8)
    onReady: startOnline,       // la stanza è piena: si gioca
    onCancel: showMenu,
  });
});

function startOnline(room) {
  // room.isHost: true per chi ha creato la partita (di solito calcola la fisica)
  // room.slot: '0' per l'host, '1', '2', … per gli altri
  if (room.isHost) room.setState({ ball: { x: 0.5, y: 0.5 } });  // stato condiviso
  room.on('state', s => draw(s));                                   // arriva a tutti
  room.setMine({ paddle: 0.5 });                                    // dati solo miei
  room.on('players-data', all => { /* all[uid] = dati di ogni giocatore */ });
  room.send('goal', { by: room.slot });                             // evento una tantum
  room.on('event', e => { if (e.type === 'goal' && !e.mine) score(e.d.by); });
  room.on('player-left', () => showMessage('Your opponent left'));
  room.on('closed', () => showMenu());                              // l'host è uscito
}
// per uscire: room.leave()
```

Senza la lobby puoi chiamare direttamente `PewPlayMP.connect({ game })` e poi `createRoom({ max })`, `joinRoom(codice)` o `quickMatch({ max })`.

## Collegamento diretto (WebRTC) — per i giochi veloci

Nelle stanze da 2 giocatori il modulo apre da solo un **collegamento diretto** tra i due browser: Firebase serve solo a presentarli (offerta e risposta passano come eventi `rtc-…`, invisibili al gioco), poi i dati viaggiano da telefono a telefono con 20–60 ms di ritardo invece di 150–300. Per trovarsi i browser chiedono il proprio indirizzo ai server **STUN pubblici e gratuiti** di Google e Cloudflare: non ricevono dati di gioco. Se il collegamento diretto non riesce (alcune reti lo bloccano) tutto continua a passare da Firebase, senza fare niente.

```js
room.on('direct', open => { /* true: collegamento diretto aperto */ });
room.on('direct-message', msg => { /* messaggi arrivati dal collegamento diretto */ });
// stato continuo: veloce, può perdersi o arrivare fuori ordine → metti sempre un numero crescente
if (!room.sendDirect({ k: 's', s: state })) room.replaceState(state);
// messaggi che devono arrivare (colpi, punti): affidabili e in ordine
if (!room.sendDirect({ k: 'hit', d: hit }, { reliable: true })) room.send('hit', hit);
```

## Giochi in tempo reale: come evitare lag e blocchi

Obiettivo (proprietario, 13/12): **il proprio pezzo (racchetta, mazza, personaggio) risponde nello stesso fotogramma
al mouse o al dito, e la palla non sembra mai arrivare in ritardo rispetto al colpo**, anche col collegamento diretto.
Il ritardo va prima **tolto dal codice** e poi **misurato**: non si alza la frequenza (es. da 60 a 120/s) né si
aggiunge un server TURN per "velocizzare" (TURN serve solo a collegarsi quando il diretto non riesce).

1. **Un solo arbitro:** l'host calcola fisica e punteggio; l'altro manda solo il suo input/posizione.
2. **Niente ritardo nel proprio comando.** Il proprio pezzo va **subito** dove sta il puntatore: niente inseguimento
   tipo `p.x += (tx - p.x) * Math.min(1, dt * 30)` (a 60 fps fa metà strada per fotogramma = ritardo anche offline).
   Si usa l'ultima posizione di `pointermove` (con `getCoalescedEvents()` se c'è) letta nello stesso
   `requestAnimationFrame` in cui si disegna. Se serve un limite fisico, si limita la **velocità** (spostamento massimo
   per passo di fisica, usato per i colpi) senza far rimanere indietro il pezzo disegnato. Lo stesso vale per i tasti:
   la mossa parte nel fotogramma in cui il tasto viene premuto.
3. **Usa `pewplay-net.js`, non riscriverlo.** `const net = PewPlayNet.create(room, { getState, onState, onEvent,
   pingEl })` e `net.frame(dt)` a ogni fotogramma. Il modulo mette a ogni messaggio `n` crescente (scarta i vecchi,
   conta persi e arrivati tardi) e `t` = orario di chi lo manda, stima lo scarto degli orologi come NTP (campione con
   il ping più basso degli ultimi 5 s) e passa a `onState(dati, età)` l'**età vera** del messaggio in ms. Manda da solo
   a 60/s col diretto e 30/s via Firebase. Eventi affidabili (colpi, punti): `net.event(tipo, dati)` → `onEvent(tipo,
   dati, età)`; `net.ageOf(t)` dà l'età di un orario dell'altro (es. l'istante di un colpo). Se al modulo manca
   qualcosa, miglioralo nel template e ricopialo in tutti i giochi che lo usano.
4. **Pezzo dell'avversario:** si disegna all'ultima posizione ricevuta + velocità × età (`net.extrapolate(x, v, età)`,
   tetto 100 ms). Nessuna interpolazione a costante fissa sopra (`v.op.x += … * dt * 30`): al massimo
   `net.correct(obj, target, dt, 50)`, e solo se il jitter misurato lo richiede.
5. **Palla prevista in locale.** Chi riceve fa girare la palla con **la stessa fisica** dell'host a ogni fotogramma
   (pareti comprese). Quando arriva uno stato: lo porta avanti di `età` con la fisica, confronta con la palla locale;
   errore piccolo → `net.correct(ball, prevista, dt, 80, soglia)` (≤ 100 ms), errore grande (colpo dell'altro, goal) →
   salto. Niente inseguimento costante della posizione ricevuta (`ball.x += (tgt.x - ball.x) * dt * 28`): crea
   l'effetto "palla che insegue".
6. **Le proprie azioni le decide chi le fa:** il colpo della mia racchetta lo calcolo sul mio schermo nel fotogramma del
   contatto, cambio subito la palla locale e lo mando all'host (messaggio affidabile, con `n` e `t`); l'host lo applica
   riportandolo all'istante del colpo. Un punto subito "in casa" del giocatore remoto si conferma dopo ~0,25 s, così un
   suo colpo in arrivo può ancora salvarlo.
7. **Loop stabile:** fisica a passo fisso (es. 120 passi/s con accumulatore) e disegno in `requestAnimationFrame`;
   l'invio lo fa `net.frame(dt)` col suo ritmo (non legato agli fps); niente oggetti
   nuovi a ogni fotogramma nel loop caldo (meno pause del garbage collector).
8. **Misurare la rete:** `net.stats()` → RTT visto dal gioco, RTT della sola rete (`room.netStats()` di
   `pewplay-mp.js` 1.3.0, da `getStats` del collegamento diretto), jitter, persi %, arrivati tardi, età, fps. Con
   `pingEl` il modulo scrive "Ping 40 ms · direct" e mette `data-level="good|ok|bad"` (colora verde ≤ 100, giallo
   ≤ 200, rosso oltre; nel canvas disegnalo tu da `net.stats()`). Il riquadro di rete (RTT, jitter, persi, età, fps,
   tempo del fotogramma) lo fa il modulo e si apre
   **solo** con la combinazione `Ctrl + Alt + Shift + N` (mai usata dai giochi: nessun tasto singolo, così non si apre
   giocando), con `?netdebug` nell'indirizzo o, sul telefono, tenendo premuta per 3 s la scritta del ping. Il gioco
   non deve reagire a quella combinazione in nessun altro modo.
9. **Nessuno resta bloccato:** se dall'altro non arriva niente per 4 s mostra "Waiting for your rival…" (con "Leave
   match"), dopo 15 s chiudi la partita. Chi tiene il gioco nascosto per 15 s esce dalla stanza; a `pagehide` chiama
   `room.leave()`.
10. **Rivincita:** evento `again` da entrambi, poi l'host riparte da zero; niente suoni o effetti quando il punteggio
   torna 0–0.

**Sonde per le prove:** il gioco registra `net.probe('ball', () => [x, y])`, `net.probe('p0', …)` (pezzo dell'host),
`net.probe('p1', …)` (pezzo dell'ospite) in coordinate del gioco, uguali sui due schermi, e `net.probe('meScreen', () =>
[clientX, clientY])` del proprio pezzo sullo schermo. Le sonde restano nel gioco (costano niente e servono alle prove).

**Prova obbligatoria della latenza**, senza hook: `node pewplay/tools/mp-test/lag-test.cjs <url> [--delay 0,50,100,150]
[--jitter 20] [--loss 2]` (passi per avviare la partita dopo la lobby: `"online": {"host": [...], "guest": [...]}` nella
ricetta `pewplay/tools/revisione/ricette/<gioco>.json`). Controlla:
- **comando locale**: errore ≈ 0 px al fotogramma dopo il movimento del puntatore (lo strumento fallisce oltre 2 px);
- **rete simulata**: la palla dell'ospite resta vicina a quella dell'host (la differenza cresce poco col ritardo), il
  pezzo dell'avversario non resta indietro più di velocità × (età + jitter);
- prova anche `--no-direct`; annota nel commit e nelle note i numeri prima/dopo.

**Prove senza rete:** nel repo `pewplay` c'è `tools/mp-test/` con un finto SDK Firebase per giocare online tra due pagine di Playwright (anche con il collegamento diretto).

## Consigli

- **Un solo "arbitro"**: fai calcolare la logica (palla, punteggi, turni) all'host e agli altri solo l'input. Così due schermi non vanno mai in disaccordo.
- **Non mandare 60 aggiornamenti al secondo**: 10–20 al secondo bastano, gli altri giocatori interpolano. Risparmi banda e la quota gratuita.
- **Nessuna chat**: `send()` accetta un `type` breve e dati del gioco. Non mostrare mai testo scritto da un altro giocatore.
- Il gioco deve restare **giocabile offline** (contro il computer o in locale): l'online è un'opzione in più.

## Sicurezza

La configurazione in `firebase-config.js` **non è un segreto**: è scritta in chiaro in ogni pagina web che usa Firebase. A proteggere i dati sono:

1. **Accesso anonimo obbligatorio** (attivo nel progetto): ogni giocatore ha un id casuale, nessun dato personale.
2. **Le regole** di `database.rules.json`:
   - nessuno può elencare tutte le stanze;
   - stato, eventi e dati dei giocatori li legge e scrive solo chi è dentro la stanza;
   - i posti sono limitati a `max` e un posto preso non può essere rubato;
   - solo l'host può chiudere la stanza; ogni giocatore può liberare solo il proprio posto;
   - qualsiasi altro campo (per esempio una "chat") viene rifiutato.

Le credenziali vere (account di servizio, token di GitHub o Cloudflare) **non vanno mai** nei repo dei giochi: stanno nei *Secrets* di GitHub Actions.

### Da fare una volta nella console (consigliato)

- **App Check** con reCAPTCHA Enterprise o v3: blocca chi usa il database fuori dai tuoi siti. Console Firebase → *App Check*.
- **Limitare la chiave API** ai tuoi domini: Google Cloud Console → *API e servizi → Credenziali* → la chiave "Browser key" → *Referrer HTTP*: `https://www.pewplay.com/*`, `https://*.pewplay.pages.dev/*`, `http://localhost:*/*`.

### Domini da autorizzare (sito pubblico **e** anteprima)

L'online deve funzionare su `www.pewplay.com`, sull'anteprima `preview.pewplay.pages.dev` e sui deploy di Cloudflare (`<hash>.pewplay.pages.dev`). Se un dominio manca, il browser mostra errori che sembrano **CORS** o `403` verso `identitytoolkit.googleapis.com`: non è un problema del sito, è Firebase che rifiuta il dominio.

1. **Firebase Console → Authentication → Settings → Authorized domains**: aggiungi `www.pewplay.com`, `pewplay.com`, `pewplay.pages.dev`, `preview.pewplay.pages.dev` (e `localhost` per le prove).
2. **Authentication → Sign-in method**: *Anonymous* deve essere **attivo**.
3. **Google Cloud Console → API e servizi → Credenziali → chiave "Browser key"**:
   - *Referrer HTTP*: `https://www.pewplay.com/*`, `https://pewplay.com/*`, `https://pewplay.pages.dev/*`, `https://*.pewplay.pages.dev/*`, `http://localhost/*`, `http://localhost:*/*`;
   - *Restrizioni API*: se ci sono, devono includere **Identity Toolkit API**, **Token Service API** e **Firebase Realtime Database API**.
4. **App Check**: se lo attivi in modalità *Enforce*, registra anche i domini dell'anteprima, altrimenti lì l'online smette di funzionare.

In caso di problemi, la console del browser (dentro il gioco) scrive `PewPlay MP: connessione non riuscita su <dominio> — <motivo>`.

### Limiti del piano gratuito (Spark)

Il Realtime Database gratuito permette **100 connessioni contemporanee**, 1 GB di dati e 10 GB di download al mese. Per qualche decina di partite in contemporanea basta. Se il multiplayer pubblico cresce, passa al piano Blaze (a consumo: si paga solo oltre la quota gratuita) e imposta un avviso di budget.

## Aggiornare le regole

Se modifichi `database.rules.json`, pubblicalo in Console Firebase → *Realtime Database → Regole* (incolla e *Pubblica*), oppure con la CLI:

```bash
npx firebase-tools deploy --only database --project pewplay-multiplayer
```

(con un `firebase.json` che contenga `{ "database": { "rules": "multiplayer/database.rules.json" } }`).
