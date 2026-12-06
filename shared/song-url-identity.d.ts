export interface QQSongIdentity {
  type: "songid" | "songmid";
  value: string;
}
export function extractNeteaseSongId(inputUrl: string): string;
export function extractAppleTrackId(inputUrl: string): { id: string; country: string } | null;
export function extractQQSongId(inputUrl: string): QQSongIdentity | null;
export function extractSpotifyTrackSegment(inputUrl: string): string;
export function extractSpotifyTrackId(inputUrl: string): string;
