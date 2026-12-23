UAE INSURANCE PORTAL  (server edition)
======================================
public/index.html   customer website (no admin code inside)
private/admin.html  admin panel (only sent after sign-in, at /admin)
server.js           the server (Node.js 18 or newer, no extra packages)
docs/admin-guide.pdf  full guide

START
 1. Install Node.js 18+ on your server (VPS, Render, Railway, etc.). Plain cPanel file hosting cannot run it.
 2. Copy .env.example to .env and fill it in (PUBLIC_URL, ADMIN_USER, ADMIN_PASSWORD at least).
 3. Run:  node server.js
 4. Put the site behind HTTPS (Render and Cloudflare already do this).

ADMIN LOGIN
 Open  https://YOUR-SITE/admin  and sign in with your username and password.
 There is no admin link on the website, and the username and password are never in any file.
 Set them with ADMIN_USER and ADMIN_PASSWORD. If you do not set a password, a random one is printed ONCE in the server log at first start.
 You can change the address with ADMIN_PATH.

RENDER
 Dashboard > your service > Environment > add ADMIN_USER, ADMIN_PASSWORD (long and unique) and PUBLIC_URL, then Save (it redeploys).
 Free instances lose all files on every restart, sleep or redeploy, so orders and settings would be lost.
 For real use: paid instance + Persistent Disk (e.g. mount path /var/data) and set DATA_DIR=/var/data.

PAYMENTS (you do NOT edit any server file)
 Admin > Payments > choose your gateway (Stripe, Telr, PayTabs, Checkout.com, or Other for any gateway with an API),
 type its keys, press "Save and test connection". When it says Connected, online payments are switched on.
 - Keys are encrypted on the server and are never shown again (the form only says "Saved and hidden").
 - Stripe: paste the secret key (sk_...). To mark orders Paid automatically, add the webhook address shown in the
   form in your Stripe dashboard (event checkout.session.completed) and paste its signing secret.
 - PayTabs / Checkout.com: the form shows the "paid notice" address to give your gateway so orders turn Paid automatically.
 - Telr: set orders to Paid in Orders after you confirm the payment in Telr.
 - Other gateway: fill the API address, header and JSON body (placeholders are listed in the form) and where the payment link is in the reply.
 The gateway settings were tested against simulated gateways. Run a test-mode payment before going live.
 Render Free loses all saved data (including keys) on restart: use a paid instance with a Persistent Disk.

SECURITY
 - The admin is not linked anywhere on the website. Username AND password are required.
 - Password is stored hashed (scrypt). 5 wrong tries lock sign-in for 15 minutes.
 - Session cookie is HttpOnly and expires after 8 hours. Changing the password signs everyone out.
 - Optional ADMIN_IPS restricts the admin to your own IP addresses.
 - Prices are recalculated on the server for every order.
 - Keep .env and the data/ folder private. Back up data/ regularly (Admin > Settings > Download backup).
 - No system is unhackable: use a long unique password and keep the server updated.

DATA
 Orders and settings are stored in data/db.json on the server. The site works without the server only as a demo.
