import { sampleCurve } from "./decryption.ts";
import { smooth } from "./motion.ts";

// Source frames, not elapsed browser frames. Rounded from the Visit-Full lens
// solve (tide.py + carriages). Keep the web cassette rigid and move the eye.
// frame, azimuth, elevation, px/unit, front centre x/y in 1080p, distance
const lens = [
  [673, 90, 18.94, 152, 595, 978, 43],
  [680, 90, 18.94, 152, 626, 978, 43],
  [685, 90, 18.94, 152, 912, 978, 43],
  [690, 90, 18.94, 152, 1019, 978, 43],
  [698, 88, 18.7, 152, 1121, 980, 43],
  [710, 85.75, 18.66, 152, 1178, 997, 43],
  [723, 84, 18.3, 152, 1177, 997, 43],
  [730, 77.6, 18, 154, 1131, 997, 44],
  [736, 74.2, 18.2, 159, 1045, 941, 43.5],
  [740, 72.9, 19, 164, 1001, 762, 42.5],
  [744, 71.6, 19, 168, 988, 571, 41],
  [751, 71.8, 18.4, 174, 986, 535, 40],
  [760, 71.9, 18.1, 176, 978, 544, 39.8],
  [765, 71.2, 18.2, 175, 948, 538, 40],
  [771, 68.8, 17.9, 172, 826, 562, 40.8],
  [778, 66.9, 17.9, 168, 746, 545, 41.5],
  [789, 66.4, 18, 166, 731, 498, 41.5],
  [811, 66.2, 18, 166, 732, 513, 41.4],
  [816, 66, 18, 166, 732, 523, 41.4],
  [820, 65.6, 18, 168, 729, 516, 41.4],
  [825, 63.6, 18.1, 169, 718, 474, 46.4],
  [827, 62, 18, 169, 712, 467, 51.2],
  [831, 58, 18.3, 167, 702, 501, 62.3],
  [835, 55.3, 18.7, 163, 697, 516, 70.7],
  [841, 54.3, 18.8, 163, 693, 515, 72],
  [850, 53.8, 18.8, 163.5, 691, 515, 72],
  [875, 53.2, 19, 163.5, 689, 548, 72],
  [900, 53, 19.1, 163.6, 688, 561, 72],
  [941, 52.9, 19.1, 163.6, 688, 565, 72],
  [948, 52.2, 19, 164.3, 699, 571, 72],
  [952, 50.1, 18.9, 166.3, 735, 583, 72],
  [956, 46.4, 18.6, 169.1, 796, 592, 72],
  [960, 41.3, 18.2, 172.4, 872, 592, 72],
  [965, 33.4, 17.5, 175.9, 967, 581, 72],
  [970, 24.3, 17.3, 177.8, 1037, 572, 72],
  [975, 15.3, 18.2, 178.4, 1070, 571, 72],
  [980, 8.6, 20.4, 178.5, 1070, 573, 72],
  [985, 4.6, 22.6, 177.7, 1050, 573, 72],
  [990, 2.4, 24, 175.7, 1021, 572, 72],
  [995, 1.1, 24.7, 173.3, 993, 569, 72],
  [999, 0.6, 25, 171.6, 973, 566, 72],
  [1010, 0, 25.1, 169.7, 948, 563, 72],
  [1024, 0, 24.5, 190.5, 947, 654, 72],
];
const channels = lens[0]
  .slice(1)
  .map((_, i) => lens.map((k) => [k[0], k[i + 1]] as const));

export function filmLens(frame: number) {
  const [yaw, elevation, scale, x, y, distance] = channels.map((c) =>
    sampleCurve(c, frame),
  );
  return {
    yaw: (yaw * Math.PI) / 180,
    elevation: (elevation * Math.PI) / 180,
    span: 1080 / scale,
    x,
    y,
    distance,
  };
}

// The web pitch is 0.62. Refit the leading and trailing slopes to that
// pitch, preserving the measured lane delays and the return's broad V.
export function filmField(row: number, lane: number, f: number) {
  const l = Math.max(-2, Math.min(2, lane));
  const peak = 700.5 - l * 2.65 + row * (0.37 + 0.023 * l);
  const outgoing =
    2.66 * Math.exp(-0.5 * ((f - peak) / (f < peak ? 2.55 : 3.5)) ** 2);
  const rest =
    0.85 * Math.exp(-0.5 * ((f - 703) / 4.5) ** 2) * (1 - smooth(Math.abs(l)));
  const arrival = 740 - l * 2.4;
  const crest = Math.max(0, arrival + 4 - f) * 0.87;
  const distance = Math.abs(row - crest);
  const envelope = Math.max(
    -0.23,
    2.15 - 0.164 * (Math.sqrt(distance * distance + 0.68) - 0.825),
  );
  const rise = smooth((f - arrival + 14) / 17);
  const release =
    smooth((f - 763) / 21) * (1 - Math.exp(-0.5 * (l / 0.51) ** 2));
  const age = Math.max(0, f - 752 - Math.abs(row) * 0.81) / 25;
  return (
    outgoing +
    rest +
    envelope *
      rise *
      (1 - 0.735 * release) *
      (1 + 0.076 * Math.sin(age * 6) * Math.exp(-age * 1.93))
  );
}

// Film's lift reaches 3.74. Normalise the second stroke to the approved
// web endpoints. Horizontal carriage offsets and nonrigid scaling are omitted.
export function filmLift(f: number) {
  return sampleCurve(
    [
      [765, 0],
      [772, 0.055],
      [778, 0.19],
      [785, 0.36],
      [792, 0.4],
      [811, 0.4],
      [816, 0.45],
      [820, 0.65],
      [823, 0.98],
      [825, 1.33],
      [827, 1.64],
      [831, 2.13],
      [834, 2.65],
      [837, 3.12],
      [841, 3.29],
      [848, 3.35],
    ],
    f,
  );
}

// lightbank.py: the search lamp runs independently of the crest. The
// fixed web inspection window includes seventeen rows behind X-001.
export function filmLamp(f: number) {
  return sampleCurve(
    [
      [715, -19],
      [717, -17.93],
      [721, -16.5],
      [725, -15.02],
      [729, -12.84],
      [731, -11],
      [735, -9],
      [739, -7],
      [742, -5],
      [744, -4],
      [745, -4],
      [746, -3],
      [747, -3],
      [749, -2],
      [750, -2],
      [752, -1],
      [755, -1],
      [756, -0.33],
      [757, 0],
    ],
    f,
  );
}
