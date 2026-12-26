# Bazzy TV landing page (bazzy.tv)

Static front door with links to Bazzy Video, Bazzy Live and BazzyBox. No build step.

**Where each link points** is set at the bottom of `index.html` (`APPS`). Flip `open: true` when an address is live
(it switches the card badge from "Opening soon" to "Open").

## About pages

`about/<app>/` holds one About page per app: `box`, `tv`, `live`, `chat`, `black` (bazzy.tv/about/box/ and so on), sharing `about/about.css` and `about/about.js`. Every app's menu bar has an **About** link to its page, and bazzy.tv's menu bar has an **About** menu listing all five. The copy is in the Bazzy Landing Page Copy doc.

## Put it on bazzy.tv (Cloudflare Pages — free)

In the Cloudflare account that holds the **bazzy.tv** zone:

1. **Workers & Pages → Create → Pages → Connect to Git**, pick `bassybob1271/bazzy-tv`.
2. Build settings: framework **None**, build command **empty**, build output directory **`apps/hub`**.
3. After the first deploy: **Custom domains → Set up a custom domain → `bazzy.tv`**, then again for `www.bazzy.tv`.
   Cloudflare adds the DNS records itself. Your Google Workspace mail records (MX/TXT) are untouched.

Every push to `main` redeploys the page.

## Everyone sees this page

bazzy.tv always shows the landing page with the five apps, signed in or not. (It used to send members straight to the
app they signed in to last; `?home` was the way around that. Old `?home` links still work and show the same page.)
When someone signs in to an app, the app sets a marker cookie for the whole domain. The landing page uses it only to
hide Sign in / Join, and the apps use it to sign people in across Bazzy:

```
bazzy_member=<video|live|box|chat|music>; Domain=.bazzy.tv; Path=/; Max-Age=31536000; SameSite=Lax; Secure
```

Set it on sign-in, clear it (`Max-Age=0`) on sign-out. It holds no account data. Bazzy TV (the film site) does this already
(`apps/video/frontend/src/store/useStore.ts`). **It only works for apps on `*.bazzy.tv`**, which is why all three live there:
video.bazzy.tv (films), live.bazzy.tv and box.bazzy.tv. The old box.bazzy.io / live.bazzy.io addresses should
301-redirect to their bazzy.tv versions once the bazzy.tv zone sits in the same Cloudflare account as the tunnel.
