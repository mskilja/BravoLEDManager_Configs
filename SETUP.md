# Setup

Passwords and keys are entered only at GitHub and Cloudflare. Never put them into this repository, a chat or an e-mail.

## 1. GitHub Pages

1. This repository > **Settings** > **Pages**.
2. **Build and deployment** > **Source**: **GitHub Actions**.
3. Commit and push all files to `main`.
4. **Actions** tab: "Publish library" must turn green. If it ran before step 2, click **Publish library** > **Run workflow** (do not re-run the old run).
5. https://mskilja.github.io/BravoLEDManager_Configs/ shows the library page.

## 2. GitHub key for the upload service

1. Your picture > **Settings** > **Developer settings** > **Personal access tokens** > **Fine-grained tokens** > **Generate new token**.
2. Name: `BravoLED upload`. Expiration: for example one year (put a reminder in your calendar).
3. **Repository access**: **Only select repositories** > `BravoLEDManager_Configs`.
4. **Permissions** > repository: **Contents** = Read and write, **Pull requests** = Read and write. Nothing else.
5. **Generate token**. Keep the page open: the key is shown only once and is needed in step 3.4.

## 3. Cloudflare

Create a free account at https://dash.cloudflare.com/sign-up (no payment card, no domain needed).

### 3.1 Worker
1. **Workers & Pages** > **Create application** > **Start with Hello World** > **Get started**.
2. Name: `bravoled-upload` > **Deploy**.

### 3.2 Database
1. **D1 SQL database** > **Create Database**. Name: `bravoled`.
2. Open its **Console**, paste the content of `service/schema.sql` and execute it. If only one line is accepted, run the lines one after the other. It is safe to run it again.

### 3.3 Connect the database
Worker `bravoled-upload` > **Bindings** > **Add binding** > **D1 database** > **Add binding**. Variable name: `DB`, database: `bravoled` > **Add binding**.

### 3.4 Secrets
Worker > **Settings** > **Variables and Secrets** > **Add**, type **Secret**:

| Variable name | Value |
|---|---|
| `GITHUB_TOKEN` | the key from step 2 |
| `SALT` | any 40 or more random letters and digits |

Then **Deploy**.

### 3.5 Code
Worker > **Edit code**. Delete everything, paste the content of `service/worker.js` > **Deploy**. After a change of `worker.js` or `schema.sql` repeat 3.2 step 2, then this step.

### 3.6 Check
Open the address of the Worker (`https://bravoled-upload.<your name>.workers.dev`). It must show `"ok":true` and "ready". Otherwise it names what is missing.

### 3.7 Logs
Worker > **Settings** > **Observability**: if logs are on, switch them off when you do not need them. They can contain internet addresses for some days.

## 4. Tell GitHub the address

This repository > **Settings** > **Secrets and variables** > **Actions** > **Variables** tab > **New repository variable**. Name: `SERVICE_URL`, value: the address of the Worker.

**Actions** > "Publish library" > **Run workflow**.

## Later

- New key (expired): repeat step 2 and replace the value of `GITHUB_TOKEN`.
- GitHub stops the nightly run after 60 days without a change in the repository and sends an e-mail. Switch it on again on the **Actions** tab.
- Approve a config: open the pull request, wait for the green check, **Merge pull request**. Refuse it: **Close pull request**.
