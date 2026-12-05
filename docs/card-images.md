# Card images

## We store URLs, never bytes

- **We store image *URLs*, never image bytes.** `cards.image_full` and
  `image_thumb` are `text`; the whole `cards` table is ~3MB for 1,288 rows, of
  which ~170KB is URL text. Every card image is served browser-to-Riot from
  `cmsassets.rgpub.io` — measured, not assumed: loading `/cards` pulls ~2.5MB
  of art across 60 requests, **all of it** from Riot's CDN and none from our
  origin. Card art therefore costs us no bandwidth and no storage **on the
  pages**, which is the claim that matters for the browser and the cube views.
  There are now **two exceptions, and the second one is not small.** The
  share-preview images fetch the cover art server-side to embed it in the PNG;
  they're CDN-cached for a day for exactly that reason. The pack image
  (`pack.png`, see [crack-a-pack.md](crack-a-pack.md)) fetches **every card in the pack** and
  composites them: roughly 290KB inbound for a preview and 920KB for a download,
  measured. It cannot be done in the browser — see that section for why — so it
  is the first feature where card art is genuinely our bandwidth, and the reason
  it requires an account.
- Card images render with a plain `<img>`, never `next/image`: optimizing through Vercel would proxy and cache them, which we are deliberately not doing yet — and would turn the line above from true into false.
- **`image_thumb` and `image_full` are the same URL on every row** — the source has no thumbnail rendition, so a grid of tiles was pulling a ~875KB PNG per card and a twelve-card draft pack came to roughly 10MB. Riot's CDN is Sanity and resizes on request, so `cardThumb`/`cardFull` in `src/lib/card-images.ts` append `?w=…&fm=webp`. This is still the source CDN serving its own asset, so it stays inside the no-proxy rule. It happens at render time rather than in the sync so it applies to rows already stored, and an unrecognised host passes through untouched.
- **`THUMB_WIDTH` is a source width, and must stay near 2× the rendered one.** Tiles render at 246 CSS px everywhere they appear, so it is 512: ~48KB, still roughly 18× lighter than the PNG. 320 was tried first and looked blurry — an undersized image on a 2× display reads as *unreadable card text*, not merely as a small picture, so trading further down the size is a false economy.
- **A card tile shows its name until the art covers it, and retries before giving up.** Art arrives over the network and a blank tile is indistinguishable from a bug — that confusion has been reported twice. `src/components/card-art.tsx` is the one implementation: the name underneath, the art painting over it, **two retries** with a short backoff, then the name for good. The first version failed permanently on the first `onError`, which assumed a failure meant a bad URL; in practice the URLs are fine and the failures are transient — one card came back blank in a draft pack while its image served a normal 200 throughout, and appeared once the pack came round and the tile re-rendered. Two details make it work and are easy to leave out. The attempt number rides in the `src` as a cache-buster, because re-assigning an identical `src` does not make a browser fetch again. And a `ref` checks `complete && !naturalWidth` on mount, because **an image that fails before hydration never fires `onError`** — the browser requested it from the server-rendered HTML and the event was over before React attached a listener. Without that check the retry never ran on the card browser's sixty-tile grid, which is where it matters most; with it, 20 forced failures all recovered.

- **Below five columns a tile asks for the 744px source, not the 512px one.**
  `THUMB_WIDTH` is 512 because tiles normally render near 246 CSS px and the
  rule is that the source stays near 2x the rendered size; a four-column grid in
  the 1600px container puts them at roughly 380px, where 512 is 1.35x and reads
  as blurred card text on a 2x display. That is the same failure that made 320
  unusable. It is the source the card detail modal already uses, so it is
  usually cached rather than newly fetched.
- **A battlefield tile asks for 1038/744 times the width, which is native at
  full size.** The CDN's `w` sets the image's width, and a battlefield is stored
  1038x744, so its width is the long edge: `w=512` gave one 512x367, about 70%
  of a portrait card's pixels, and `FULL_WIDTH` shrank it below native. In a
  grid tile that long edge renders around 1.4 tile widths, turned or as printed,
  so battlefields looked blurry beside the cards around them. Only `CardTile`
  passes `landscape` to `cardThumb`/`cardFull` for the image it shows; the
  detail modal's full image and the hover preview do not, because they draw a
  battlefield no wider than a portrait card. The one other caller is the
  modal's placeholder layer below, which passes it only to reproduce the tile's
  URL.
- **The detail modal's art pane opens on the tile's own image, with the full one
  painting over it.** `CardDetail` layers `cardThumb(imageThumb ?? imageFull,
  isLandscape(type))` underneath the `cardFull` image (absolute, `aria-hidden`,
  `alt=""`). The grid has already loaded that rendition, so the pane has art
  the instant the box opens instead of sitting blank until the 744px image
  arrives. **It must stay byte-for-byte the URL `CardTile` requests**, or it is
  a fresh fetch and shows nothing sooner than the full image would. It matches
  the five-column-and-up tile only: below five columns the tile asks for
  `cardFull(source, landscape)` instead, so there the layer is a fresh fetch,
  though for a portrait card the full image above it is then the cached one.
- **The first screen of art loads at once; everything else stays lazy.**
  `CardArt` takes `priority` (`loading="eager"`, `fetchPriority="high"`), and
  only what is on screen when a page opens sets it: the first 12 tiles of
  `/cards` (`FIRST_SCREEN_TILES`, two rows at the widest layout), the first 12
  of a cube's visual view counted across sections, and every card of a draft
  pack. Lazy loading waits for layout to show an image is near the viewport,
  which for the first row is pure delay, and the browser then queues sixty
  tiles at equal priority. Marking more than the first screen spends the hint
  on nothing. Every card image also decodes off the main thread
  (`decoding="async"`).
- **Hovering or focusing a tile starts its full art downloading**
  (`warmFullArt` in `card-visuals.tsx`), so the detail box usually opens with
  the sharp image already cached rather than the tile's rendition waiting to be
  replaced. Once per URL per page, and exactly the `cardFull(imageFull)` URL the
  box requests; any other width would be a second download of the same card.
