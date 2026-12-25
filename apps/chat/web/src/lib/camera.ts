import { facingModeFromLocalTrack, LocalVideoTrack, Room, VideoPresets } from "livekit-client";

export type Facing = "user" | "environment";

/** Which way a camera points. Webcams and anything that doesn't say count as front ("user"). */
export function facingOf(track: LocalVideoTrack | MediaStreamTrack | undefined | null): Facing {
  if (!track) return "user";
  return facingModeFromLocalTrack(track, { defaultFacingMode: "user" }).facingMode === "environment" ? "environment" : "user";
}

/** Phones and tablets with more than one camera. Only useful once camera permission is given:
 *  before that, browsers may list a single unnamed camera. */
export async function canFlipCamera(): Promise<boolean> {
  if (typeof window === "undefined" || !navigator.maxTouchPoints || !window.matchMedia("(pointer: coarse)").matches) return false;
  return (await Room.getLocalDevices("videoinput", false).catch(() => [])).length > 1;
}

/** Switch a running camera between front and back; everyone in the call sees the change without a rejoin.
 *  Phones open one camera at a time, so the old one stops first: if the other won't start, go back to it. */
export async function flipCamera(track: LocalVideoTrack): Promise<Facing> {
  const from = facingOf(track);
  const start = (facingMode: Facing) => track.restartTrack({ facingMode, resolution: VideoPresets.h720.resolution });
  try {
    await start(from === "user" ? "environment" : "user");
  } catch (e) {
    await start(from).catch(() => {});
    throw e;
  }
  return facingOf(track);
}
