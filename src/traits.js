import { hashString } from './utils.js';

/* ================================================================== v6 per-individual nature (trait)
   Every pet is born with one of four temperaments, picked deterministically from its genome seed.
   The trait is expressed purely through habits & motion (never through marks on the clean body):
     · walk / hop speed            → speed
     · how often it chooses to nap → restBias
     · how eagerly it inspects objects → curiousBias
     · how often it hops & spins   → playBias
     · how often it stares at you  → stareBias
     · how easily it gets startled / sulks → timid
     · tiny build differences       → footGap, sxMul, syMul, bounce
   The autonomous state machine (behavior.js) uses these weights to choose what the pet does next. */

export const TRAITS = {
  curious: {
    id: 'curious', name: '호기심쟁이',
    speed: 1.10, restBias: 0.62, curiousBias: 1.85, playBias: 1.0, stareBias: 1.0, timid: 0.55,
    footGap: 0.198, sxMul: 1.0, syMul: 0.985, bounce: 1.05, tilt: 1.25,
  },
  sleepy: {
    id: 'sleepy', name: '잠보',
    speed: 0.88, restBias: 1.95, curiousBias: 0.68, playBias: 0.55, stareBias: 0.7, timid: 0.7,
    footGap: 0.176, sxMul: 1.02, syMul: 0.97, bounce: 0.9, tilt: 0.85,
  },
  playful: {
    id: 'playful', name: '장난꾸러기',
    speed: 1.16, restBias: 0.6, curiousBias: 1.1, playBias: 2.05, stareBias: 1.05, timid: 0.45,
    footGap: 0.208, sxMul: 0.985, syMul: 0.99, bounce: 1.18, tilt: 1.1,
  },
  timid: {
    id: 'timid', name: '겁쟁이',
    speed: 1.0, restBias: 1.05, curiousBias: 0.8, playBias: 0.62, stareBias: 0.55, timid: 1.6,
    footGap: 0.170, sxMul: 0.99, syMul: 1.015, bounce: 0.96, tilt: 0.8,
  },
};

export const TRAIT_IDS = ['curious', 'sleepy', 'playful', 'timid'];

/** deterministic nature of one individual from its seed */
export function traitForSeed(seed) {
  let h = hashString('trait|' + String(seed >>> 0));
  // extra avalanche so neighbouring seeds don't land on the same trait
  h = (h ^ (h >>> 15)) >>> 0; h = Math.imul(h, 2246822519) >>> 0; h = (h ^ (h >>> 13)) >>> 0;
  const t = TRAITS[TRAIT_IDS[h % TRAIT_IDS.length]];
  return t;
}

export function traitForGenome(genome) {
  if (!genome) return TRAITS.curious;
  if (genome.trait && TRAITS[genome.trait]) return TRAITS[genome.trait];
  return traitForSeed(genome.seed ?? 1);
}
