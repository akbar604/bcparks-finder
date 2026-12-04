# BC Parks Finder

A web app for your iPhone that:

- finds every reservable BC Parks campground and day-use pass location within a set distance of you (200 km by default)
- shows which campgrounds have open nights in the next 90 days, or for the dates you pick
- sends a push notification to your phone when a campsite opens up for your dates, whether from a cancellation or from newly released dates
- reminds you when day-use passes for your date are released (7:00 am, two days before)

It runs for free on GitHub: **GitHub Pages** hosts the app, and a **GitHub Action** checks availability every 10 minutes.

## How it works

```
camping.bcparks.ca ──(every 10 min)──► GitHub Action (scripts/check.mjs)
                                          │  writes data/parks.json, data/status.json
                                          │  sends push ─────────► ntfy app on your iPhone
                                          ▼
                                     your repository ◄──── web app (GitHub Pages) reads data,
                                                           saves your alerts to watches.json
```

The BC Parks reservation site doesn't let web pages on other sites read its data, so your phone can't check it directly. The GitHub Action does the checking and saves the results in your repository, where the app reads them.

## Setup (about 15 minutes)

### 1. Create the repository
1. On GitHub, create a new **public** repository, for example `bcparks-finder`. Use a public repository because scheduled Actions are free and unlimited there. A private repository would use up the monthly free minutes in about 2 weeks.
2. Upload every file from this folder, including the hidden `.github` folder. On the repository page, choose **Add file → Upload files** and drag in the folder's contents.
   *Tip: on a Mac, press Cmd+Shift+. in Finder to show the hidden `.github` folder.*

### 2. Turn on the Action
1. In the repository, go to **Settings → Actions → General**. Under *Workflow permissions*, choose **Read and write permissions** and click **Save**.
2. Go to the **Actions** tab. If you're asked, click **I understand my workflows, go ahead and enable them**.
3. Click **Check BC Parks availability**, then **Run workflow**. The first run builds the park list and scans every park, which takes about 5 minutes.

### 3. Get notifications on your iPhone
1. Install **ntfy** from the App Store. It's free and needs no account.
2. Make up a topic name that is hard to guess, such as `bcparks-yourname-7f3k9q`. Anyone who knows the name can read your alerts, so treat it like a password.
3. In the ntfy app, tap **+** and subscribe to that topic. Allow notifications.
4. In GitHub, go to **Settings → Secrets and variables → Actions → New repository secret**. Set the name to `NTFY_TOPIC` and the value to your topic name.

### 4. Publish the app
1. Go to **Settings → Pages**. Under *Source*, choose **Deploy from a branch**, then select **main** and **/ (root)**, and click **Save**.
2. After a minute, the app is live at `https://YOUR-USERNAME.github.io/bcparks-finder/`.
3. Open it in Safari on your iPhone, tap **Share → Add to Home Screen**, and it works like an app.

### 5. Let the app save alerts (one time)
The app saves your alerts to `watches.json` in the repository. To let it do that with one tap:
1. Go to GitHub **Settings (your profile) → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Under *Repository access*, choose **Only select repositories** and pick `bcparks-finder`. Under *Permissions → Contents*, choose **Read and write**. Set an expiry, such as 1 year.
3. In the app, open **Alerts → Settings**, paste the token, and tap **Save settings**.

If you'd rather not use a token, tap **Copy watches.json** in the app and paste the text into `watches.json` on GitHub.

## Using it
- **Camping tab:** Tap 📍 to use your location, or type a town. Drag the radius slider to change the distance; it measures in a straight line, not driving distance. Pick an arrival date and number of nights to see only campgrounds that have every night free.
- **🔔 Alert me:** Choose an arrival date, the number of nights, and optionally *flexible by N days* and particular campgrounds. Save. When saving a change, the Action runs right away; after that, it checks about every 10 minutes. You're notified each time a site *becomes* free. Tapping the notification opens the booking page for that campground and those dates.
- **Day-use tab:** Lists pass locations (Joffre Lakes, Garibaldi trailheads, Golden Ears lots, Mount Seymour in winter) and their seasons. **⏰ Remind me** sends a push when passes for your date are released.

## Limits to know
- **Cancellations for day-use passes can't be tracked.** The day-use pass system only shares pass numbers with signed-in sessions in its own website, so this app reminds you when passes are released instead. If a date is sold out, check reserve.bcparks.ca/dayuse again closer to the day, since cancelled passes go back into the pool.
- **Frontcountry campsites are fully supported.** Backcountry, marine, and group areas are listed with a link, but they don't get alerts, because the reservation system reports their availability differently.
- **Timing:** GitHub sometimes runs scheduled jobs a few minutes late, and popular sites can be rebooked within minutes. Book as soon as a notification arrives.
- **A free night isn't always bookable.** Some campgrounds require a minimum stay or a certain arrival day. Alerts count only sites that are free for *every* night you asked for, but the booking site has the final say.
- **Keeping it running:** GitHub pauses scheduled Actions in repositories with no activity for 60 days. The checker commits fresh data a few times a day, which keeps the schedule running. If alerts ever stop, open the Actions tab and re-enable the workflow.
- **Be considerate:** The checker sends about one request per second and does a full scan only every 6 hours. Please keep these limits. BC Parks also has its own free *Notify Me* feature on camping.bcparks.ca, with up to 5 email alerts, which you can use alongside this app.

## Files
| File | What it is |
|---|---|
| `index.html`, `app.js` | The web app |
| `scripts/check.mjs` | The availability checker the Action runs |
| `scripts/lib.mjs` | Shared helpers (date math, distances, BC Parks URLs) |
| `.github/workflows/check.yml` | Runs the checker every 10 minutes |
| `watches.json` | Your alerts (the app edits this) |
| `data/dayuse.json` | Day-use pass locations and seasons. Update the dates each season. |
| `data/parks.json`, `data/status.json`, `data/state.json` | Created by the checker |
| `scripts/test/` | Offline tests: `node scripts/test/run-tests.mjs` |

Not affiliated with BC Parks. Always confirm details on bcparks.ca before you travel.
