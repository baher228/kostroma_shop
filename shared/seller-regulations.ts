export type RegulationInput = {
  section: string;
  title: string;
  body: string;
  important: boolean;
};

export type Regulation = RegulationInput & { id: number; revision: number };

export const groupRegulations = (regulations: Regulation[]) => {
  const groups = new Map<string, Regulation[]>();
  for (const regulation of regulations) {
    const existing = groups.get(regulation.section);
    if (existing) existing.push(regulation);
    else groups.set(regulation.section, [regulation]);
  }
  return groups;
};
