export const PARKING_SEARCH_SEED = 0x5041524b;
export const PARKING_SEARCH_LIMIT = 48;

export type ParkingSearchSummary = {
  seed: number;
  baseline: number;
  evaluated: number;
  method: "enumerate" | "genetic";
  exhaustive: boolean;
  baselineBest?: { candidateId: string; total: number; shortfallTotal: number; averageAccessMeters?: number;
    maxAccessMeters?: number; reviewOnly: boolean };
};

export type Genome = readonly number[];
export type GenomeEvaluation<T> = { genome: Genome; value?: T };

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return (size: number) => {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    return Math.floor(state / 4_294_967_296 * size);
  };
}

/** Run a bounded search of discrete recipes. Every member is evaluated once. */
export function exploreParkingGenomes<T>(options: {
  sizes: readonly number[];
  baseline: readonly GenomeEvaluation<T>[];
  evaluate: (genome: Genome) => T | undefined;
  compare: (left: T, right: T) => number;
  budget?: number;
  seed?: number;
}) {
  const { sizes, baseline, evaluate, compare, seed = PARKING_SEARCH_SEED } = options;
  const budget = Math.min(PARKING_SEARCH_LIMIT, Math.max(0, options.budget ?? PARKING_SEARCH_LIMIT));
  const key = (genes: Genome) => genes.join(",");
  const baselineSize = baseline.length;
  const seen = new Set(baseline.map(member => key(member.genome)));
  const evaluated: GenomeEvaluation<T>[] = [];
  const size = sizes.reduce((product, dimension) => product * dimension, 1);
  const exhaustive = size <= budget + seen.size;
  const method = exhaustive ? "enumerate" : "genetic";
  const summary = (): ParkingSearchSummary => ({ seed, baseline: baselineSize, evaluated: evaluated.length, method, exhaustive: seen.size === size });
  if (!budget || !size || seen.size >= size) return { evaluated, summary: summary() };

  const run = (genome: Genome) => {
    const id = key(genome);
    if (seen.has(id) || evaluated.length >= budget) return;
    seen.add(id);
    const member = { genome, value: evaluate(genome) };
    evaluated.push(member);
    return member;
  };
  let position = 0;
  function nextGenome() {
    let index = position++;
    return sizes.map(dimension => {
      const allele = index % dimension;
      index = Math.floor(index / dimension);
      return allele;
    });
  }
  if (exhaustive) {
    while (position < size && evaluated.length < budget) run(nextGenome());
    return { evaluated, summary: summary() };
  }

  const random = seededRandom(seed);
  const ranking = (left: GenomeEvaluation<T>, right: GenomeEvaluation<T>) => left.value === undefined
    ? Number(right.value !== undefined) : right.value === undefined ? -1 : compare(left.value, right.value);
  const populationSize = 12, elites = 2;
  let population = [...baseline].sort(ranking).slice(0, populationSize);
  const variable = sizes.flatMap((dimension, gene) => dimension > 1 ? [gene] : []);
  const randomGenome = () => sizes.map(dimension => random(dimension));
  while (evaluated.length < budget && seen.size < size) {
    const offspring = population.slice(0, elites);
    const choose = () => {
      let winner = population[random(population.length)]!;
      for (let i = 0; i < 2; i++) {
        const contender = population[random(population.length)]!;
        if (ranking(contender, winner) < 0) winner = contender;
      }
      return winner.genome;
    };
    let retries = 0;
    while (offspring.length < populationSize && evaluated.length < budget && seen.size < size) {
      let genome: number[];
      if (++retries > populationSize * 3) {
        genome = nextGenome();
      } else if (population.length && random(5)) {
        const first = choose(), second = choose();
        genome = first.map((allele, gene) => random(2) ? allele : second[gene]!);
        const gene = variable[random(variable.length)]!;
        genome[gene] = (genome[gene]! + 1 + random(sizes[gene]! - 1)) % sizes[gene]!;
      } else {
        genome = randomGenome();
      }
      const child = run(genome);
      if (child) offspring.push(child);
    }
    population = offspring.sort(ranking);
  }
  return { evaluated, summary: summary() };
}
