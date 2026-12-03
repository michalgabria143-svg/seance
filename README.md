# Séance

Anonymous random text chat with a Halloween theme. Summon a spirit, talk to a stranger, and watch every message fade away.

**Live app:** https://seance-qxe0.onrender.com (free hosting; the first visit after a quiet period can take about a minute)

## Features

- Random one-to-one text matching; the other person is only ever "Spirit"
- Messages disappear after 30 seconds
- "Next spirit", "Leave" and "Report and leave" controls
- 18+ confirmation, enforced by the server
- Messages are rendered as plain text, limited to 500 characters and 5 per 10 seconds
- No accounts, no database, no message logging; all state lives in memory

## Run locally

Requires Node.js 24 or a recent LTS release.

```
npm install
npm start
```

Open http://localhost:3000 in two browser windows. Set the `PORT` environment variable to use another port.

## Test

```
npm test
```

## Built with Kiro

The project was built spec-first in Kiro IDE. The requirements, design and task list are in [`.kiro/specs/seance`](.kiro/specs/seance).

## License

[MIT](LICENSE)
