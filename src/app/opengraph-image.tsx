import { ImageResponse } from "next/og";

import { loadHeroCards } from "@/app/home-data";
import { cardShareImage } from "@/lib/card-images";
import { fetchImageData, OG, OG_CONTENT_TYPE, OG_HEADERS, OG_SIZE, OgMark } from "@/lib/og";

export const alt = "cubebound.gg: build, share and draft Riftbound cubes";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

/** One card of the fan, portrait. A battlefield is turned upright inside it. */
const CARD_W = 214;
const CARD_H = 300;

/** Left, centre, right: the same fan the home hero draws. */
const FAN = [
  { x: -190, y: 18, rotate: -10 },
  { x: 190, y: 18, rotate: 10 },
  { x: 0, y: 0, rotate: 0 },
] as const;

interface FanCard {
  data: string;
  turned: boolean;
}

/**
 * Today's hero picks as data URIs, or an empty list when any is missing.
 *
 * A fan of two reads as a mistake, so it is three or nothing. Any failure
 * (the database, the snapshot, Riot's CDN) degrades to the text-only card
 * rather than failing the render, because a scraper caches a 500.
 */
async function loadFan(): Promise<FanCard[]> {
  try {
    const { cards } = await loadHeroCards();
    if (cards.length < 3) return [];
    const fan = await Promise.all(
      cards.slice(0, 3).map(async (card) => ({
        // `src` is already a WebP thumb; this re-asks the CDN for JPEG,
        // because Satori cannot decode WebP. See `cardShareImage`.
        data: await fetchImageData(cardShareImage(card.src)),
        turned: card.turned,
      })),
    );
    return fan.every((card) => card.data)
      ? fan.map((card) => ({ data: card.data!, turned: card.turned }))
      : [];
  } catch {
    return [];
  }
}

/**
 * The site-wide share preview, used by the landing page and inherited by any
 * route that doesn't define its own.
 *
 * Laid out down the middle because Google's result thumbnail is a centre crop
 * of roughly a square: the fan and the wordmark sit inside it, and the
 * tagline is for the platforms that show the full width.
 */
export default async function Image() {
  const fan = await loadFan();

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: OG.background,
          // A warm bloom behind the fan, the same accent the lit cube edges use.
          backgroundImage: `radial-gradient(circle at 50% 40%, rgba(255,106,43,0.28), rgba(9,9,11,0) 60%)`,
        }}
      >
        {fan.length === 3 ? (
          <div
            style={{
              display: "flex",
              position: "relative",
              width: CARD_W + 400,
              height: CARD_H + 30,
              marginBottom: 28,
            }}
          >
            {FAN.map((place, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  position: "absolute",
                  left: 200 + place.x,
                  top: place.y,
                  width: CARD_W,
                  height: CARD_H,
                  borderRadius: 14,
                  overflow: "hidden",
                  transform: `rotate(${place.rotate}deg)`,
                  boxShadow: "0 18px 40px rgba(0,0,0,0.6)",
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={fan[i].data}
                  alt=""
                  width={fan[i].turned ? CARD_H : CARD_W}
                  height={fan[i].turned ? CARD_W : CARD_H}
                  style={
                    fan[i].turned
                      ? {
                          position: "absolute",
                          left: (CARD_W - CARD_H) / 2,
                          top: (CARD_H - CARD_W) / 2,
                          transform: "rotate(90deg)",
                          objectFit: "cover",
                        }
                      : { objectFit: "cover" }
                  }
                />
              </div>
            ))}
          </div>
        ) : (
          <div style={{ display: "flex", marginBottom: 30 }}>
            <OgMark size={150} />
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          {fan.length === 3 && <OgMark size={64} />}
          <div
            style={{
              display: "flex",
              fontSize: fan.length === 3 ? 72 : 90,
              fontWeight: 700,
              color: OG.text,
            }}
          >
            cubebound<span style={{ color: OG.muted }}>.gg</span>
          </div>
        </div>
        <div style={{ display: "flex", marginTop: 14, fontSize: 36, color: OG.text }}>
          Build, share and draft Riftbound cubes
        </div>
      </div>
    ),
    { ...size, headers: OG_HEADERS },
  );
}
