/* P&ID Designer — procdata-lib.js: PID.ProcCalc
 * Pure process-engineering calculation engine (no DOM, never mutates a doc):
 *   fluid library (~50 fluids) + property estimates at P/T, unit systems (SI / US), pipe dimension tables
 *   (NPS/DN × schedule), Darcy-Weisbach / Colebrook line hydraulics, velocity limits by service, recommended sizes,
 *   pump head / NPSHa, control valve Kv/Cv (IEC 60534 simplified), relief valve orifice (API 520 simplified,
 *   API 526 letters D..T), heat exchanger duty (Q = m·cp·ΔT, latent heat), LMTD, area estimate.
 * All results are PRELIMINARY ESTIMATES. Internal units: kg/h, m³/h, barg (pressure), bar (differential),
 * °C, kg/m³, cP, kJ/kg·K, m, mm, m/s, kW.
 */
(function (PID) {
  'use strict';

  const G = 9.80665;
  const PATM = 1.01325;          // bar
  const R = 8.314462;            // J/mol·K
  const LN10 = Math.LN10;
  const isNum = v => typeof v === 'number' && isFinite(v);
  const num = v => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    const s = String(v).trim().replace(',', '.');
    const m = /^[-+]?\d*\.?\d+(e[-+]?\d+)?/i.exec(s);
    return m ? +m[0] : null;
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ==============================================================================================================
   * Fluid library
   * ============================================================================================================ */
  // Liquids: rho = density at 20 °C (kg/m³), beta = volumetric expansion (1/K), mu20/mu80 = viscosity (cP) at 20/80 °C,
  // cp kJ/kg·K, mw g/mol, pc critical pressure (bar a), ant = Antoine [A,B,C] (log10 mmHg, °C), pvFix = vapour pressure
  // (bar a, used when no Antoine data), pvWater = vapour pressure as a fraction of water's, tb normal boiling point °C,
  // hv latent heat kJ/kg. Gases: mw, k = cp/cv, mu (cP at 20 °C), cp, z.
  // Values are typical handbook figures, good to a few per cent near ambient conditions.
  const W_ANT = [8.07131, 1730.63, 233.426], W_ANT2 = [8.14019, 1810.94, 244.485];
  const FLUIDS = [
    // ---- water & aqueous
    { id: 'water', name: 'Water', group: 'Water & aqueous', phase: 'L', rho: 998.2, mu20: 1.002, mu80: 0.355, cp: 4.18, mw: 18.02, pc: 220.6, ant: W_ANT, water: true, tb: 100, hv: 2257,
      re: /\bwater\b|\bh2o\b|\bpw\b|\bdw\b|\bwfi\b|\bdemin|\bdm\b|potable|\bbfw\b|\bww\b/i, fb: /drain|effluent|waste|sewer|\bdr\b/i },
    { id: 'cw', name: 'Cooling water', group: 'Water & aqueous', phase: 'L', like: 'water', service: 'coolingWater', re: /cooling\s*water|\bcw[sr]?\b|tower water|\bctw/i },
    { id: 'chw', name: 'Chilled water', group: 'Water & aqueous', phase: 'L', like: 'water', service: 'coolingWater', re: /chilled\s*water|\bchw[sr]?\b/i },
    { id: 'condensate', name: 'Steam condensate', group: 'Water & aqueous', phase: 'L', like: 'water', re: /condensate|\bsc\b|\bcd\b|\bcond\b/i },
    { id: 'seawater', name: 'Seawater', group: 'Water & aqueous', phase: 'L', rho: 1025, beta: 0.00025, mu20: 1.08, mu80: 0.39, cp: 3.99, mw: 18.02, pc: 220, ant: W_ANT, pvWater: 0.98, tb: 100.5, hv: 2257, re: /sea\s*water|\bsw\b|salt water/i },
    { id: 'brine', name: 'Brine (CaCl₂ 25 %)', group: 'Water & aqueous', phase: 'L', rho: 1230, beta: 0.0004, mu20: 3.0, mu80: 1.0, cp: 2.9, mw: 18.02, pc: 220, pvWater: 0.75, tb: 107, hv: 2200, re: /brine/i },
    { id: 'glycolwater', name: 'Glycol / water 50 %', group: 'Water & aqueous', phase: 'L', rho: 1070, beta: 0.0006, mu20: 4.0, mu80: 1.0, cp: 3.3, mw: 30, pc: 150, pvWater: 0.8, tb: 107, hv: 1600, re: /glycol.?water|\bgw\b|antifreeze/i },
    { id: 'broth', name: 'Fermentation broth', group: 'Water & aqueous', phase: 'L', rho: 1030, beta: 0.0003, mu20: 2.0, mu80: 0.8, cp: 3.9, mw: 18.02, pc: 220, pvWater: 0.98, tb: 100, hv: 2257, re: /broth|harvest|\bbeer\b|wort|culture|ferment/i },
    { id: 'glucose', name: 'Glucose solution 30 %', group: 'Water & aqueous', phase: 'L', rho: 1127, beta: 0.0004, mu20: 3.0, mu80: 0.9, cp: 3.4, mw: 18.02, pc: 220, pvWater: 0.95, tb: 101, hv: 2200, re: /glucose|sugar|nutrient|\bmedi(a|um)\b|\bgl\b|syrup|dextrose/i },
    { id: 'slurry', name: 'Slurry (20 % solids)', group: 'Water & aqueous', phase: 'L', rho: 1150, beta: 0.0003, mu20: 10, mu80: 4, cp: 3.6, mw: 18.02, pc: 220, pvWater: 1, tb: 100, hv: 2257, re: /slurry|sludge|\bmud\b/i },
    // ---- acids & alkalis
    { id: 'h2so4', name: 'Sulphuric acid 98 %', group: 'Acids & alkalis', phase: 'L', rho: 1830, beta: 0.00057, mu20: 26, mu80: 6, cp: 1.42, mw: 98.08, pc: 64, pvFix: 0.00001, tb: 337, hv: 511, re: /sulph?uric|sulfuric|h2so4|oleum/i },
    { id: 'hcl', name: 'Hydrochloric acid 32 %', group: 'Acids & alkalis', phase: 'L', rho: 1160, beta: 0.00045, mu20: 1.8, mu80: 0.8, cp: 2.6, mw: 23, pc: 100, pvFix: 0.04, tb: 84, hv: 1800, re: /hydrochloric|\bhcl\b(?!.*gas)|muriatic/i },
    { id: 'hno3', name: 'Nitric acid 60 %', group: 'Acids & alkalis', phase: 'L', rho: 1370, beta: 0.0009, mu20: 2.0, mu80: 0.8, cp: 2.6, mw: 34, pc: 100, pvFix: 0.01, tb: 120, hv: 1500, re: /nitric|hno3/i },
    { id: 'acetic', name: 'Acetic acid', group: 'Acids & alkalis', phase: 'L', rho: 1049, beta: 0.00107, mu20: 1.22, mu80: 0.56, cp: 2.05, mw: 60.05, pc: 57.9, ant: [7.38782, 1533.313, 222.309], tb: 118, hv: 395, re: /acetic|vinegar|ethanoic/i },
    { id: 'acid', name: 'Acid solution (dilute)', group: 'Acids & alkalis', phase: 'L', rho: 1050, beta: 0.0003, mu20: 1.1, mu80: 0.4, cp: 3.9, mw: 18.02, pc: 220, pvWater: 0.97, tb: 101, hv: 2257, fb: /\bacid\b/i },
    { id: 'naoh50', name: 'Caustic soda 50 %', group: 'Acids & alkalis', phase: 'L', rho: 1525, beta: 0.0005, mu20: 78, mu80: 12, cp: 3.2, mw: 30, pc: 220, pvFix: 0.002, tb: 140, hv: 2000, re: /naoh\s*50|caustic\s*(soda\s*)?50|50\s*%\s*(naoh|caustic)/i },
    { id: 'naoh', name: 'Caustic soda 20 %', group: 'Acids & alkalis', phase: 'L', rho: 1219, beta: 0.0004, mu20: 4.5, mu80: 1.3, cp: 3.6, mw: 22, pc: 220, pvWater: 0.85, tb: 108, hv: 2200, re: /naoh|caustic|sodium hydroxide|\blye\b|alkal|\bbase\b/i },
    { id: 'nh3aq', name: 'Ammonia solution 25 %', group: 'Acids & alkalis', phase: 'L', rho: 910, beta: 0.0006, mu20: 1.3, mu80: 0.5, cp: 4.3, mw: 18, pc: 150, pvFix: 0.5, tb: 38, hv: 1500, re: /aqueous ammonia|ammonia (solution|water)|ammonium hydroxide|\bnh4oh\b/i },
    // ---- solvents & chemicals
    { id: 'methanol', name: 'Methanol', group: 'Solvents & chemicals', phase: 'L', rho: 791, beta: 0.00119, mu20: 0.59, mu80: 0.27, cp: 2.53, mw: 32.04, pc: 81, ant: [8.08097, 1582.271, 239.726], tb: 64.7, hv: 1100, re: /methanol|\bmeoh\b|methyl alcohol/i },
    { id: 'ethanol', name: 'Ethanol', group: 'Solvents & chemicals', phase: 'L', rho: 789, beta: 0.0011, mu20: 1.2, mu80: 0.43, cp: 2.44, mw: 46.07, pc: 61.4, ant: [8.20417, 1642.89, 230.3], tb: 78.4, hv: 846, re: /ethanol|\betoh\b|ethyl alcohol|\balcohol\b/i },
    { id: 'ipa', name: 'Isopropanol', group: 'Solvents & chemicals', phase: 'L', rho: 786, beta: 0.00109, mu20: 2.4, mu80: 0.6, cp: 2.6, mw: 60.1, pc: 47.6, ant: [8.11778, 1580.92, 219.61], tb: 82.5, hv: 663, re: /isopropanol|\bipa\b|isopropyl/i },
    { id: 'acetone', name: 'Acetone', group: 'Solvents & chemicals', phase: 'L', rho: 790, beta: 0.00143, mu20: 0.32, mu80: 0.2, cp: 2.15, mw: 58.08, pc: 47, ant: [7.02447, 1161.0, 224.0], tb: 56, hv: 518, re: /acetone|propanone/i },
    { id: 'benzene', name: 'Benzene', group: 'Solvents & chemicals', phase: 'L', rho: 879, beta: 0.00121, mu20: 0.65, mu80: 0.32, cp: 1.74, mw: 78.11, pc: 48.9, ant: [6.90565, 1211.033, 220.79], tb: 80.1, hv: 394, re: /benzene/i },
    { id: 'toluene', name: 'Toluene', group: 'Solvents & chemicals', phase: 'L', rho: 867, beta: 0.00108, mu20: 0.59, mu80: 0.32, cp: 1.7, mw: 92.14, pc: 41.1, ant: [6.95464, 1344.8, 219.482], tb: 110.6, hv: 351, re: /toluene|toluol/i },
    { id: 'xylene', name: 'Xylene', group: 'Solvents & chemicals', phase: 'L', rho: 864, beta: 0.001, mu20: 0.62, mu80: 0.34, cp: 1.72, mw: 106.2, pc: 36, ant: [6.99052, 1453.43, 215.31], tb: 139, hv: 340, re: /xylene/i },
    { id: 'hexane', name: 'n-Hexane', group: 'Solvents & chemicals', phase: 'L', rho: 655, beta: 0.00135, mu20: 0.31, mu80: 0.18, cp: 2.26, mw: 86.18, pc: 30.2, ant: [6.87601, 1171.17, 224.41], tb: 68.7, hv: 335, re: /hexane/i },
    { id: 'heptane', name: 'n-Heptane', group: 'Solvents & chemicals', phase: 'L', rho: 684, beta: 0.00124, mu20: 0.41, mu80: 0.23, cp: 2.24, mw: 100.2, pc: 27.4, ant: [6.89385, 1264.37, 216.636], tb: 98.4, hv: 317, re: /heptane/i },
    { id: 'meg', name: 'Ethylene glycol (MEG)', group: 'Solvents & chemicals', phase: 'L', rho: 1113, beta: 0.00057, mu20: 19.9, mu80: 3.3, cp: 2.38, mw: 62.07, pc: 82, ant: [8.09083, 2088.936, 203.454], tb: 197, hv: 800, re: /\bmeg\b|ethylene glycol|\bglycol\b/i },
    { id: 'glycerol', name: 'Glycerol', group: 'Solvents & chemicals', phase: 'L', rho: 1261, beta: 0.0005, mu20: 1410, mu80: 32, cp: 2.43, mw: 92.09, pc: 75, pvFix: 0.0001, tb: 290, hv: 974, re: /glycerol|glycerin/i },
    { id: 'solvent', name: 'Solvent (generic)', group: 'Solvents & chemicals', phase: 'L', like: 'toluene', fb: /solvent/i },
    // ---- hydrocarbons & oils
    { id: 'crudelight', name: 'Crude oil, light (35 °API)', group: 'Hydrocarbons & oils', phase: 'L', rho: 850, beta: 0.0008, mu20: 6, mu80: 2.2, cp: 2.0, mw: 200, pc: 25, pvFix: 0.4, tb: 60, hv: 300, re: /light crude|\bcrude\b(?!.*heavy)/i },
    { id: 'crudeheavy', name: 'Crude oil, heavy (20 °API)', group: 'Hydrocarbons & oils', phase: 'L', rho: 930, beta: 0.0007, mu20: 150, mu80: 25, cp: 1.9, mw: 400, pc: 15, pvFix: 0.1, tb: 150, hv: 250, re: /heavy crude/i },
    { id: 'gasoline', name: 'Gasoline / naphtha', group: 'Hydrocarbons & oils', phase: 'L', rho: 740, beta: 0.00095, mu20: 0.6, mu80: 0.35, cp: 2.2, mw: 100, pc: 30, pvFix: 0.6, tb: 40, hv: 330, re: /gasoline|petrol|naphtha/i },
    { id: 'kerosene', name: 'Kerosene / Jet A-1', group: 'Hydrocarbons & oils', phase: 'L', rho: 800, beta: 0.00099, mu20: 1.6, mu80: 0.8, cp: 2.0, mw: 170, pc: 22, pvFix: 0.01, tb: 180, hv: 250, re: /kerosene|\bjet\b|paraffin|\bkero\b/i },
    { id: 'diesel', name: 'Diesel / gas oil', group: 'Hydrocarbons & oils', phase: 'L', rho: 840, beta: 0.00083, mu20: 3.5, mu80: 1.4, cp: 2.0, mw: 200, pc: 20, pvFix: 0.005, tb: 250, hv: 250, re: /diesel|gas\s*oil|\bago\b|\bdo\b/i },
    { id: 'hfo', name: 'Heavy fuel oil', group: 'Hydrocarbons & oils', phase: 'L', rho: 980, beta: 0.0007, mu20: 3000, mu80: 100, cp: 1.8, mw: 500, pc: 15, pvFix: 0.01, tb: 350, hv: 220, re: /\bhfo\b|heavy fuel|bunker|residu|\bfuel oil\b|\bfo\b/i },
    { id: 'lube', name: 'Lube oil (ISO VG 46)', group: 'Hydrocarbons & oils', phase: 'L', rho: 870, beta: 0.00065, mu20: 120, mu80: 13, cp: 1.9, mw: 450, pc: 12, pvFix: 0.0001, tb: 350, hv: 200, re: /lube|lubricat|seal oil|\blo\b|hydraulic oil/i },
    { id: 'thermaloil', name: 'Thermal oil', group: 'Hydrocarbons & oils', phase: 'L', rho: 870, beta: 0.0007, mu20: 30, mu80: 5, cp: 2.1, mw: 350, pc: 15, pvFix: 0.001, tb: 320, hv: 200, re: /thermal oil|hot oil|heat transfer (oil|fluid)|\bhtf\b|\bho\b/i },
    { id: 'lpg', name: 'Propane, liquid (LPG)', group: 'Hydrocarbons & oils', phase: 'L', rho: 500, beta: 0.003, mu20: 0.1, mu80: 0.06, cp: 2.6, mw: 44.1, pc: 42.5, ant: [6.80398, 803.81, 246.99], tb: -42, hv: 356, re: /\blpg\b|liquid propane|propane.*liq/i },
    { id: 'butaneliq', name: 'Butane, liquid', group: 'Hydrocarbons & oils', phase: 'L', rho: 579, beta: 0.002, mu20: 0.17, mu80: 0.1, cp: 2.4, mw: 58.12, pc: 38, ant: [6.80896, 935.86, 238.73], tb: -0.5, hv: 385, re: /liquid butane|butane.*liq/i },
    { id: 'oil', name: 'Oil (generic)', group: 'Hydrocarbons & oils', phase: 'L', like: 'diesel', fb: /\boil\b|\bfuel\b/i },
    // ---- liquefied gases
    { id: 'nh3', name: 'Ammonia, liquid', group: 'Liquefied gases', phase: 'L', rho: 610, beta: 0.0024, mu20: 0.14, mu80: 0.08, cp: 4.74, mw: 17.03, pc: 113.3, ant: [7.3605, 926.132, 240.17], tb: -33.3, hv: 1190, re: /liquid ammonia|ammonia.*liq|anhydrous/i },
    { id: 'cl2', name: 'Chlorine, liquid', group: 'Liquefied gases', phase: 'L', rho: 1410, beta: 0.0019, mu20: 0.34, mu80: 0.2, cp: 0.95, mw: 70.9, pc: 79.8, ant: [6.9379, 861.34, 246.33], tb: -34, hv: 288, re: /liquid chlorine|chlorine.*liq/i },
    // ---- steam & gases
    { id: 'steam', name: 'Steam', group: 'Steam & gases', phase: 'G', steam: true, mw: 18.02, k: 1.33, mu: 0.0125, cp: 2.08, pc: 220.6, hv: 2100, re: /steam|\b[lmh]p?s\b|\bstm\b|vapou?r/i },
    { id: 'air', name: 'Air', group: 'Steam & gases', phase: 'G', mw: 28.96, k: 1.4, mu: 0.0181, cp: 1.006, re: /\bair\b|\bia\b|\bpa\b|\bsa\b|instrument air|plant air|\bcda\b/i },
    { id: 'n2', name: 'Nitrogen', group: 'Steam & gases', phase: 'G', mw: 28.01, k: 1.4, mu: 0.0176, cp: 1.04, re: /nitrogen|\bn2\b|\bn\b|inert/i },
    { id: 'o2', name: 'Oxygen', group: 'Steam & gases', phase: 'G', mw: 32.0, k: 1.4, mu: 0.0204, cp: 0.918, re: /oxygen|\bo2\b/i },
    { id: 'h2', name: 'Hydrogen', group: 'Steam & gases', phase: 'G', mw: 2.016, k: 1.41, mu: 0.0088, cp: 14.3, re: /hydrogen(?! sulph| sulf)|\bh2\b/i },
    { id: 'co2', name: 'Carbon dioxide', group: 'Steam & gases', phase: 'G', mw: 44.01, k: 1.29, mu: 0.0147, cp: 0.844, re: /carbon dioxide|\bco2\b/i },
    { id: 'co', name: 'Carbon monoxide', group: 'Steam & gases', phase: 'G', mw: 28.01, k: 1.4, mu: 0.0176, cp: 1.04, re: /carbon monoxide|\bco\b/i },
    { id: 'ch4', name: 'Methane', group: 'Steam & gases', phase: 'G', mw: 16.04, k: 1.31, mu: 0.011, cp: 2.22, re: /methane|\bch4\b/i },
    { id: 'ng', name: 'Natural gas', group: 'Steam & gases', phase: 'G', mw: 18.0, k: 1.29, mu: 0.011, cp: 2.1, re: /natural gas|\bng\b|\bfg\b|fuel gas/i, fb: /\bgas\b/i },
    { id: 'ethane', name: 'Ethane', group: 'Steam & gases', phase: 'G', mw: 30.07, k: 1.19, mu: 0.0092, cp: 1.75, re: /ethane/i },
    { id: 'propane', name: 'Propane (gas)', group: 'Steam & gases', phase: 'G', mw: 44.1, k: 1.13, mu: 0.008, cp: 1.67, re: /propane/i },
    { id: 'butane', name: 'Butane (gas)', group: 'Steam & gases', phase: 'G', mw: 58.12, k: 1.1, mu: 0.0074, cp: 1.7, re: /butane/i },
    { id: 'ethylene', name: 'Ethylene', group: 'Steam & gases', phase: 'G', mw: 28.05, k: 1.24, mu: 0.0101, cp: 1.53, re: /ethylene(?! glycol)/i },
    { id: 'nh3g', name: 'Ammonia (gas)', group: 'Steam & gases', phase: 'G', mw: 17.03, k: 1.31, mu: 0.0098, cp: 2.09, re: /ammonia|\bnh3\b/i },
    { id: 'cl2g', name: 'Chlorine (gas)', group: 'Steam & gases', phase: 'G', mw: 70.9, k: 1.34, mu: 0.0133, cp: 0.48, re: /chlorine|\bcl2\b/i },
    { id: 'h2s', name: 'Hydrogen sulphide', group: 'Steam & gases', phase: 'G', mw: 34.08, k: 1.32, mu: 0.0124, cp: 1.0, re: /hydrogen sulph|hydrogen sulf|\bh2s\b|sour gas/i },
    { id: 'so2', name: 'Sulphur dioxide', group: 'Steam & gases', phase: 'G', mw: 64.07, k: 1.29, mu: 0.0125, cp: 0.62, re: /sulph?ur dioxide|sulfur dioxide|\bso2\b/i },
    { id: 'hclg', name: 'Hydrogen chloride (gas)', group: 'Steam & gases', phase: 'G', mw: 36.46, k: 1.41, mu: 0.0143, cp: 0.8, re: /hydrogen chloride|hcl gas/i },
    { id: 'ar', name: 'Argon', group: 'Steam & gases', phase: 'G', mw: 39.95, k: 1.67, mu: 0.0223, cp: 0.52, re: /argon|\bar\b/i },
    { id: 'he', name: 'Helium', group: 'Steam & gases', phase: 'G', mw: 4.0, k: 1.66, mu: 0.0196, cp: 5.19, re: /helium|\bhe\b/i },
    { id: 'fluegas', name: 'Flue gas', group: 'Steam & gases', phase: 'G', mw: 29.5, k: 1.33, mu: 0.017, cp: 1.1, re: /flue|exhaust|combustion gas|flare/i },
    { id: 'offgas', name: 'Off-gas (air + CO₂)', group: 'Steam & gases', phase: 'G', mw: 30.0, k: 1.39, mu: 0.0178, cp: 1.0, re: /off.?gas|\bog\b|vent gas|exhaust air|\bvents?\b/i },
  ];
  const FLUID = {};
  FLUIDS.forEach(f => {
    if (f.like) {
      const base = FLUIDS.find(x => x.id === f.like);
      for (const k in base) if (!(k in f) && k !== 'id' && k !== 'name' && k !== 're' && k !== 'fb' && k !== 'group') f[k] = base[k];
    }
    FLUID[f.id] = f;
  });
  const FLUID_GROUPS = [];
  FLUIDS.forEach(f => { if (FLUID_GROUPS.indexOf(f.group) < 0) FLUID_GROUPS.push(f.group); });

  /** Library fluid for a free-text fluid name / line-number service code, or null. */
  function matchFluid(text) {
    const s = String(text || '').trim();
    if (!s) return null;
    const exact = FLUIDS.find(f => f.id === s.toLowerCase() || f.name.toLowerCase() === s.toLowerCase());
    if (exact) return exact;
    // the most specific (longest) match wins: 'cooling water' beats 'water', 'glycol water' beats 'glycol';
    // on a tie the fluid listed first wins
    let best = null, bestLen = 0;
    for (const f of FLUIDS) {
      const m = f.re && f.re.exec(s);
      if (m && m[0].length > bestLen) { best = f; bestLen = m[0].length; }
    }
    if (best) return best;
    for (const f of FLUIDS) if (f.fb && f.fb.test(s)) return f;
    return null;
  }
  /** Fluid service code from a line number like '50-PA-103-S1' (the alphabetic token). */
  function lineNoService(lineNo) {
    const parts = String(lineNo || '').toUpperCase().split(/[-\s/]+/);
    for (const p of parts) if (/^[A-Z]{1,4}$/.test(p)) return p;
    return '';
  }

  /* ---------- property estimates ---------- */

  const mmHgToBar = 0.00133322;
  function antoineP(ant, T) { return Math.pow(10, ant[0] - ant[1] / (ant[2] + T)) * mmHgToBar; }
  function waterPv(T) { return antoineP(T <= 100 ? W_ANT : W_ANT2, T); }
  /** Saturation temperature of water (°C) at an absolute pressure (bar a). */
  function waterTsat(pa) {
    const mm = Math.max(1e-6, pa) / mmHgToBar;
    let T = W_ANT[1] / (W_ANT[0] - Math.log10(mm)) - W_ANT[2];
    if (T > 100) T = W_ANT2[1] / (W_ANT2[0] - Math.log10(mm)) - W_ANT2[2];
    return T;
  }
  /** Water density (kg/m³), 0–150 °C (Tanaka-style fit, extended linearly). */
  function waterRho(T) {
    const t = clamp(T, 0, 100);
    let rho = 1000 * (1 - (t + 288.9414) / (508929.2 * (t + 68.12963)) * Math.pow(t - 3.9863, 2));
    if (T > 100) rho -= (T - 100) * 0.85;
    return rho;
  }
  /** Latent heat of water (kJ/kg) at T °C (Watson). */
  function waterHv(T) { return 2257 * Math.pow(Math.max(0.01, (374 - T) / 274), 0.38); }

  function liquidMu(f, T) {
    if (!isNum(f.mu20)) return 1;
    if (!isNum(f.mu80) || f.mu80 <= 0) return f.mu20;
    const b = Math.log(f.mu20 / f.mu80) / (1 / 293.15 - 1 / 353.15);
    const mu = f.mu20 * Math.exp(b * (1 / (T + 273.15) - 1 / 293.15));
    return clamp(mu, f.mu20 / 200, f.mu20 * 50);
  }
  function vapourP(f, T) {
    if (f.ant) return antoineP(f.ant, T);
    if (isNum(f.pvWater)) return waterPv(T) * f.pvWater;
    if (isNum(f.pvFix)) {
      // fixed figure at ~38 °C; scale roughly with temperature (doubles every 15 K)
      return f.pvFix * Math.pow(2, (T - 38) / 15);
    }
    return null;
  }
  function steamZ(pa) { return clamp(1 - 0.0075 * Math.pow(Math.max(pa, 0), 0.85), 0.5, 1); }

  /** Properties of a fluid at T (°C) and P (barg). overrides: {rho, mu, cp, mw, k, pv}. */
  function properties(fluid, T, P, ov) {
    ov = ov || {};
    const f = typeof fluid === 'string' ? FLUID[fluid] : fluid;
    const t = isNum(T) ? T : 20;
    const p = isNum(P) ? P : 0;
    const pa = Math.max(0.001, p + PATM);
    const out = { fluid: f || null, T: t, P: p, Pa: pa, phase: f ? f.phase : null, warnings: [] };
    if (!f) {
      out.rho = num(ov.rho); out.mu = num(ov.mu); out.cp = num(ov.cp); out.mw = num(ov.mw); out.k = num(ov.k); out.pv = num(ov.pv);
      return out;
    }
    if (f.phase === 'G') {
      const z = f.steam ? steamZ(pa) : (f.z || 1);
      const mw = num(ov.mw) || f.mw;
      out.z = z;
      out.mw = mw;
      out.k = num(ov.k) || f.k;
      out.cp = num(ov.cp) || f.cp;
      out.rho = num(ov.rho) || pa * 1e5 * mw / 1000 / (z * R * (t + 273.15));
      out.mu = num(ov.mu) || f.mu * Math.pow((t + 273.15) / 293.15, 0.7);
      out.rhoN = mw / 22.414;   // kg/Nm³ (0 °C, 1.01325 bar)
      if (f.steam) {
        out.tsat = waterTsat(pa);
        out.hv = waterHv(out.tsat);
        out.superheat = t - out.tsat;
        if (t < out.tsat - 1) out.warnings.push({ key: 'wet', text: `Steam at ${fmt(t)} °C is below its saturation temperature (${fmt(out.tsat)} °C at ${fmt(p)} barg): wet steam / condensate expected` });
      }
    } else {
      out.mw = num(ov.mw) || f.mw;
      out.cp = num(ov.cp) || f.cp;
      out.rho = num(ov.rho) || (f.water ? waterRho(t) : f.rho / (1 + (f.beta || 0.0008) * (t - 20)));
      out.mu = num(ov.mu) || (f.water ? liquidMu({ mu20: 1.002, mu80: 0.355 }, t) : liquidMu(f, t));
      out.pv = num(ov.pv) !== null ? num(ov.pv) : (f.water ? waterPv(t) : vapourP(f, t));
      out.pc = f.pc || null;
      out.hv = f.water ? waterHv(t) : f.hv;
      if (isNum(out.pv) && out.pv > pa * 1.02) {
        out.flashing = true;
        out.warnings.push({ key: 'flash', text: `Vapour pressure ${fmt(out.pv)} bar a exceeds the line pressure (${fmt(pa)} bar a): the liquid will flash — check phase / pressure` });
      }
    }
    return out;
  }

  /* ==============================================================================================================
   * Units
   * ============================================================================================================ */
  // f: multiply the internal (SI) value by f to get US; off: offset (temperature)
  const QTY = {
    massFlow: { si: 'kg/h', us: 'lb/h', f: 2.20462 },
    volFlow: { si: 'm³/h', us: 'gpm', f: 4.40287 },
    stdFlow: { si: 'Nm³/h', us: 'SCFM', f: 0.6215 },
    pressure: { si: 'barg', us: 'psig', f: 14.5038 },
    pressureA: { si: 'bar a', us: 'psia', f: 14.5038 },
    dp: { si: 'bar', us: 'psi', f: 14.5038 },
    dpLen: { si: 'bar/100 m', us: 'psi/100 ft', f: 4.42075 },
    temp: { si: '°C', us: '°F', f: 1.8, off: 32 },
    dtemp: { si: 'K', us: '°F', f: 1.8 },
    density: { si: 'kg/m³', us: 'lb/ft³', f: 0.062428 },
    visc: { si: 'cP', us: 'cP', f: 1 },
    velocity: { si: 'm/s', us: 'ft/s', f: 3.28084 },
    length: { si: 'm', us: 'ft', f: 3.28084 },
    head: { si: 'm', us: 'ft', f: 3.28084 },
    diameter: { si: 'mm', us: 'in', f: 1 / 25.4 },
    power: { si: 'kW', us: 'hp', f: 1.34102 },
    duty: { si: 'kW', us: 'Btu/h', f: 3412.14 },
    area: { si: 'mm²', us: 'in²', f: 1 / 645.16 },
    hxArea: { si: 'm²', us: 'ft²', f: 10.7639 },
    cp: { si: 'kJ/kg·K', us: 'Btu/lb·°F', f: 0.238846 },
    htc: { si: 'W/m²·K', us: 'Btu/h·ft²·°F', f: 0.17611 },
    rhov2: { si: 'Pa', us: 'lb/ft·s²', f: 0.67197 },
    mw: { si: 'kg/kmol', us: 'lb/lbmol', f: 1 },
    none: { si: '', us: '', f: 1 },
  };
  const Units = {
    QTY,
    unit: (q, sys) => (QTY[q] ? QTY[q][sys === 'US' ? 'us' : 'si'] : ''),
    /** internal -> display */
    to(q, v, sys) {
      if (!isNum(v)) return null;
      const d = QTY[q];
      if (!d || sys !== 'US') return v;
      return v * d.f + (d.off || 0);
    },
    /** display -> internal */
    from(q, v, sys) {
      v = num(v);
      if (v === null) return null;
      const d = QTY[q];
      if (!d || sys !== 'US') return v;
      return (v - (d.off || 0)) / d.f;
    },
    fmt(q, v, sys, opts) {
      const x = Units.to(q, v, sys);
      if (x === null) return '—';
      return fmt(x, opts && opts.sig) + (opts && opts.bare ? '' : (Units.unit(q, sys) ? ' ' + Units.unit(q, sys) : ''));
    },
  };

  /** Engineering number format: 3 significant figures, thousands grouped, no trailing zeros. */
  function fmt(v, sig) {
    if (!isNum(v)) return '—';
    sig = sig || 3;
    const a = Math.abs(v);
    if (a === 0) return '0';
    if (a >= 1e7 || a < 1e-4) return v.toExponential(2).replace('e+', 'e');
    let s;
    if (a >= Math.pow(10, sig)) s = String(Math.round(v));
    else {
      const d = Math.max(0, sig - 1 - Math.floor(Math.log10(a)));
      s = v.toFixed(Math.min(d, 6));
      if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    }
    const parts = s.split('.');
    if (Math.abs(+parts[0]) >= 10000) parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return parts.join('.');
  }

  /* ==============================================================================================================
   * Pipe dimensions (ASME B36.10 / B36.19, mm)
   * ============================================================================================================ */
  // [nps label, nps number, DN, OD, wall: {10S, 40, STD, 80, XS, 160}]
  const PIPE = [
    ['1/2', 0.5, 15, 21.3, [2.11, 2.77, 2.77, 3.73, 3.73, 4.78]],
    ['3/4', 0.75, 20, 26.7, [2.11, 2.87, 2.87, 3.91, 3.91, 5.56]],
    ['1', 1, 25, 33.4, [2.77, 3.38, 3.38, 4.55, 4.55, 6.35]],
    ['1-1/4', 1.25, 32, 42.2, [2.77, 3.56, 3.56, 4.85, 4.85, 6.35]],
    ['1-1/2', 1.5, 40, 48.3, [2.77, 3.68, 3.68, 5.08, 5.08, 7.14]],
    ['2', 2, 50, 60.3, [2.77, 3.91, 3.91, 5.54, 5.54, 8.74]],
    ['2-1/2', 2.5, 65, 73.0, [3.05, 5.16, 5.16, 7.01, 7.01, 9.53]],
    ['3', 3, 80, 88.9, [3.05, 5.49, 5.49, 7.62, 7.62, 11.13]],
    ['4', 4, 100, 114.3, [3.05, 6.02, 6.02, 8.56, 8.56, 13.49]],
    ['5', 5, 125, 141.3, [3.4, 6.55, 6.55, 9.53, 9.53, 15.88]],
    ['6', 6, 150, 168.3, [3.4, 7.11, 7.11, 10.97, 10.97, 18.26]],
    ['8', 8, 200, 219.1, [3.76, 8.18, 8.18, 12.7, 12.7, 23.01]],
    ['10', 10, 250, 273.0, [4.19, 9.27, 9.27, 15.09, 12.7, 28.58]],
    ['12', 12, 300, 323.8, [4.57, 10.31, 9.53, 17.48, 12.7, 33.32]],
    ['14', 14, 350, 355.6, [4.78, 11.13, 9.53, 19.05, 12.7, 35.71]],
    ['16', 16, 400, 406.4, [4.78, 12.7, 9.53, 21.44, 12.7, 40.49]],
    ['18', 18, 450, 457.0, [4.78, 14.27, 9.53, 23.83, 12.7, 45.24]],
    ['20', 20, 500, 508.0, [5.54, 15.09, 9.53, 26.19, 12.7, 50.01]],
    ['24', 24, 600, 610.0, [6.35, 17.48, 9.53, 30.96, 12.7, 59.54]],
  ];
  const SCHEDULES = ['10S', '40', 'STD', '80', 'XS', '160'];
  const SIZES = PIPE.map(r => ({ nps: r[0], npsNum: r[1], dn: r[2], od: r[3], walls: r[4] }));
  // absolute roughness (mm)
  const MATERIALS = {
    CS: { name: 'Carbon steel', eps: 0.045 },
    CSold: { name: 'Carbon steel (corroded)', eps: 0.15 },
    SS: { name: 'Stainless steel', eps: 0.015 },
    PE: { name: 'Plastic (PE / PVC / PP)', eps: 0.0015 },
    GRP: { name: 'GRP / FRP', eps: 0.01 },
    CU: { name: 'Copper / tubing', eps: 0.0015 },
    CI: { name: 'Cast / ductile iron', eps: 0.26 },
    LINED: { name: 'Lined steel (PTFE / rubber)', eps: 0.01 },
  };

  function sizeByNps(n) { return SIZES.find(s => Math.abs(s.npsNum - n) < 1e-6) || null; }
  function sizeByDn(dn) { return SIZES.find(s => s.dn === dn) || null; }
  function wall(size, sch) {
    let i = SCHEDULES.indexOf(String(sch || '40').toUpperCase());
    if (i < 0) i = 1;
    return size.walls[i];
  }
  /** Internal diameter (mm) of a standard size + schedule. */
  function pipeID(size, sch) { return size.od - 2 * wall(size, sch); }

  /** Parse a size text: '4"', '4 in', '2-1/2"', '1 1/2"', 'DN100', '100', 'NPS 6'. Returns size row or null. */
  function parseSize(text, prefer) {
    let s = String(text || '').trim();
    if (!s) return null;
    let m = /^DN\s*(\d+)/i.exec(s);
    if (m) return sizeByDn(+m[1]);
    m = /^NPS\s*([\d.\-\/ ]+)/i.exec(s);
    const frac = t => {
      t = t.trim().replace(/\s+/, '-');
      const mm = /^(\d+)(?:-(\d+)\/(\d+))?$/.exec(t) || /^(\d+)\/(\d+)$/.exec(t);
      if (!mm) return num(t);
      if (mm.length === 3) return +mm[1] / +mm[2];
      return +mm[1] + (mm[2] ? +mm[2] / +mm[3] : 0);
    };
    if (m) return sizeByNps(frac(m[1]));
    m = /^(\d+(?:[-\s]\d+\/\d+)?|\d+\/\d+|\d*\.\d+)\s*(?:"|''|”|in\b|inch)/i.exec(s);
    if (m) return sizeByNps(frac(m[1]));
    m = /^(\d+(?:\.\d+)?)\s*(mm)?\b/i.exec(s);
    if (m) {
      const v = +m[1];
      if (m[2]) return sizeByDn(v) || nearestDn(v);
      const dn = sizeByDn(v);
      const nps = sizeByNps(v);
      if (dn && nps) return prefer === 'US' ? nps : dn;  // '20' / '24': ambiguous
      return dn || nps || (v >= 15 ? nearestDn(v) : null);
    }
    return null;
  }
  function nearestDn(v) {
    let best = null;
    for (const s of SIZES) if (!best || Math.abs(s.dn - v) < Math.abs(best.dn - v)) best = s;
    return best;
  }
  /** Size label: style 'dn' ('DN100'), 'mm' ('100'), 'in' ('4"'). */
  function sizeLabel(size, style) {
    if (!size) return '';
    if (style === 'in') return size.nps + '"';
    if (style === 'mm') return String(size.dn);
    return 'DN' + size.dn;
  }
  /** How a drawing writes its sizes (most common style among `texts`), defaulting by unit system. */
  function sizeStyleOf(texts, sys) {
    const c = { dn: 0, mm: 0, in: 0 };
    for (const t of texts || []) {
      const s = String(t || '').trim();
      if (!s) continue;
      if (/^DN/i.test(s)) c.dn++;
      else if (/"|''|”|\bin\b|inch|NPS/i.test(s)) c.in++;
      else if (/^\d/.test(s)) c.mm++;
    }
    const best = Object.keys(c).sort((a, b) => c[b] - c[a])[0];
    if (c[best] > 0) return best;
    return sys === 'US' ? 'in' : 'dn';
  }

  /* ==============================================================================================================
   * Hydraulics
   * ============================================================================================================ */

  /** Darcy friction factor: 64/Re (laminar), Colebrook-White (turbulent), interpolated in 2000–4000. */
  function friction(Re, relRough) {
    if (!(Re > 0)) return null;
    const colebrook = re => {
      // Swamee-Jain start, then fixed-point iteration on 1/√f
      let f = 0.25 / Math.pow(Math.log10(relRough / 3.7 + 5.74 / Math.pow(re, 0.9)), 2);
      let x = 1 / Math.sqrt(f);
      for (let i = 0; i < 30; i++) {
        const nx = -2 * Math.log10(relRough / 3.7 + 2.51 * x / re);
        if (Math.abs(nx - x) < 1e-9) { x = nx; break; }
        x = nx;
      }
      return 1 / (x * x);
    };
    if (Re < 2000) return 64 / Re;
    if (Re > 4000) return colebrook(Re);
    const fl = 64 / 2000, ft = colebrook(4000);
    return fl + (ft - fl) * (Re - 2000) / 2000;
  }

  // Velocity / pressure-drop guidance by service (typical rules of thumb; dpMax in bar/100 m, dpPct = % of P abs per 100 m)
  const SERVICES = {
    pumpSuction: { name: 'Liquid — pump suction', vmin: 0.3, vmax: 1.5, dpMax: 0.12 },
    pumpDischarge: { name: 'Liquid — pump discharge', vmin: 1.0, vmax: 3.0, dpMax: 0.45 },
    liquid: { name: 'Liquid — general process', vmin: 0.5, vmax: 2.5, dpMax: 0.35 },
    coolingWater: { name: 'Cooling / chilled water', vmin: 1.0, vmax: 3.0, dpMax: 0.4 },
    viscous: { name: 'Viscous liquid (> 50 cP)', vmin: 0.3, vmax: 1.5, dpMax: 0.8 },
    gravity: { name: 'Gravity flow / drain', vmin: 0.3, vmax: 1.0, dpMax: 0.1 },
    gas: { name: 'Gas / vapour', vmin: 2, vmax: 20, dpPct: 2, rhov2: 15000 },
    gasVac: { name: 'Gas — vacuum / low pressure', vmin: 2, vmax: 30, dpPct: 1, rhov2: 15000 },
    steam: { name: 'Steam — saturated', vmin: 10, vmax: 35, dpPct: 2 },
    steamSH: { name: 'Steam — superheated', vmin: 15, vmax: 50, dpPct: 2 },
    twoPhase: { name: 'Two-phase / flashing', vmin: 3, vmax: 15, dpMax: 0.5 },
  };
  const ERO_C = 100; // API RP 14E C-factor (continuous service)
  /** Erosional velocity (m/s), API RP 14E: Ve = C/√ρ (ft/s, lb/ft³) -> 1.22·C/√ρ (m/s, kg/m³). */
  const erosional = rho => (rho > 0 ? 1.22 * ERO_C / Math.sqrt(rho) : null);

  /** Limits for a service and pressure: {vmin, vmax, dpMax (bar/100 m), rhov2}. */
  function limits(serviceKey, Pa) {
    const s = SERVICES[serviceKey] || SERVICES.liquid;
    const dpMax = s.dpMax || (s.dpPct ? Math.max(0.02, s.dpPct / 100 * (Pa || PATM)) : null);
    return { key: serviceKey, name: s.name, vmin: s.vmin, vmax: s.vmax, dpMax, rhov2: s.rhov2 || null };
  }

  /**
   * Hydraulics of one line: m (kg/h), rho, mu (cP), ID (mm), eps (mm), L (m, optional).
   * Returns {Q (m³/h), A (m²), v, Re, f, regime, dp100 (bar/100 m), dp (bar over L), rhov2, ve}.
   */
  function hydraulics(m, rho, mu, idMm, epsMm, L) {
    if (!(m > 0 && rho > 0 && idMm > 0)) return null;
    const D = idMm / 1000;
    const A = Math.PI * D * D / 4;
    const Q = m / rho;                    // m³/h
    const v = Q / 3600 / A;
    const muPa = (mu > 0 ? mu : 1) / 1000;
    const Re = rho * v * D / muPa;
    const f = friction(Re, (epsMm || 0.045) / idMm);
    const dpPerM = f / D * rho * v * v / 2;                     // Pa/m
    const dp100 = dpPerM * 100 / 1e5;                           // bar/100 m
    return {
      Q, A, v, Re, f, D: idMm, regime: Re < 2000 ? 'laminar' : Re < 4000 ? 'transitional' : 'turbulent',
      dp100, dp: isNum(L) && L > 0 ? dpPerM * L / 1e5 : null, rhov2: rho * v * v, ve: erosional(rho), vh: v * v / (2 * G),
    };
  }

  /**
   * Size a line: stream = {m, rho, mu, Pa, service}, opts = {sch, eps, size (current size row), L}.
   * Returns {limits, current: {size, id, h, status, problems}, recommended: {size, id, h}, candidates}.
   */
  function sizeLine(st, opts) {
    opts = opts || {};
    const lim = limits(st.service, st.Pa);
    const sch = opts.sch || '40';
    const eps = opts.eps || 0.045;
    const judge = h => {
      const problems = [];
      if (!h) return { status: 'unknown', problems };
      if (h.v > lim.vmax) problems.push({ key: 'fast', sev: 'warning', text: `Velocity ${fmt(h.v)} m/s is above the ${fmt(lim.vmax)} m/s limit for ${lim.name.toLowerCase()}` });
      if (lim.dpMax && h.dp100 > lim.dpMax * 1.0001) problems.push({ key: 'dp', sev: 'warning', text: `Pressure drop ${fmt(h.dp100)} bar/100 m is above the ${fmt(lim.dpMax)} bar/100 m guide` });
      if (lim.rhov2 && h.rhov2 > lim.rhov2) problems.push({ key: 'rhov2', sev: 'warning', text: `ρv² = ${fmt(h.rhov2)} Pa exceeds ${fmt(lim.rhov2)} Pa (noise / vibration)` });
      if (h.ve && h.v > h.ve) problems.push({ key: 'erosion', sev: 'error', text: `Velocity exceeds the erosional velocity ${fmt(h.ve)} m/s (API RP 14E, C = ${ERO_C})` });
      if (h.v < lim.vmin) problems.push({ key: 'slow', sev: 'info', text: `Velocity ${fmt(h.v)} m/s is below ${fmt(lim.vmin)} m/s — line may be oversized${st.phase === 'L' && st.mu > 5 ? ' (solids may settle)' : ''}` });
      const bad = problems.some(p => p.sev !== 'info');
      return { status: bad ? (problems.some(p => p.key === 'fast' || p.key === 'erosion' || p.key === 'rhov2') ? 'fast' : 'dp') : problems.length ? 'slow' : 'ok', problems };
    };
    const at = size => {
      const id = pipeID(size, sch);
      const h = hydraulics(st.m, st.rho, st.mu, id, eps, opts.L);
      return Object.assign({ size, id, sch, h }, judge(h));
    };
    const candidates = SIZES.map(at);
    // smallest size that meets the upper limits (velocity, Δp, ρv², erosion)
    let rec = candidates.find(c => c.h && c.status !== 'fast' && c.status !== 'dp');
    if (!rec) rec = candidates[candidates.length - 1];
    const current = opts.size ? at(opts.size) : null;
    return { limits: lim, current, recommended: rec, candidates, sch, eps };
  }

  /* ==============================================================================================================
   * Pump
   * ============================================================================================================ */
  const MOTORS = [0.18, 0.25, 0.37, 0.55, 0.75, 1.1, 1.5, 2.2, 3, 4, 5.5, 7.5, 11, 15, 18.5, 22, 30, 37, 45, 55, 75, 90, 110, 132, 160, 200, 250, 315, 355, 400, 450, 500, 560, 630, 710, 800, 1000];
  function motorFor(kw) {
    if (!(kw > 0)) return null;
    const margin = kw < 22 ? 1.25 : kw < 55 ? 1.15 : 1.1;
    const need = kw * margin;
    return { kw: MOTORS.find(m => m >= need) || Math.ceil(need / 50) * 50, margin };
  }
  /**
   * Pump hydraulics. inp = {m, rho, pv (bar a), Psrc (barg), zs (m), dpS (bar), Pd (barg, explicit) | Pdst (barg),
   * zd (m), dpD (bar), dpCv (bar), dpX (bar), eff (0..1), npshr (m)}.
   */
  function pump(inp) {
    const r = { warnings: [] };
    const rho = inp.rho;
    if (!(inp.m > 0 && rho > 0)) { r.warnings.push({ sev: 'info', text: 'Enter the flow on the suction or discharge line to size the pump' }); return r; }
    r.Q = inp.m / rho;
    const rg = rho * G / 1e5;                         // bar per m of liquid
    r.Ps = inp.Psrc + rg * (inp.zs || 0) - (inp.dpS || 0);
    if (isNum(inp.Pd)) { r.Pd = inp.Pd; r.pdMode = 'given'; } else {
      r.Pd = inp.Pdst + rg * (inp.zd || 0) + (inp.dpD || 0) + (inp.dpCv || 0) + (inp.dpX || 0);
      r.pdMode = 'system';
    }
    r.dP = r.Pd - r.Ps;
    r.H = r.dP / rg;
    r.Hs = (r.Ps + PATM) / rg;
    if (isNum(inp.pv)) r.npsha = (r.Ps + PATM - inp.pv) / rg;
    r.Phyd = Math.max(0, r.Q * r.dP / 36);            // kW (no power when no head is needed)
    r.eff = inp.eff > 0 ? inp.eff : 0.65;
    r.Pshaft = r.Phyd / r.eff;
    r.motor = r.Pshaft > 0 ? motorFor(r.Pshaft) : null;
    if (r.H < 0) r.warnings.push({ sev: 'warning', key: 'neg', text: 'The suction pressure is higher than the discharge pressure: no pump head is needed' });
    if (isNum(r.npsha)) {
      if (isNum(inp.npshr) && inp.npshr > 0) {
        r.npshMargin = r.npsha - inp.npshr;
        if (r.npshMargin < 1 || r.npsha < 1.1 * inp.npshr) r.warnings.push({ sev: 'error', key: 'npsh', text: `NPSHa ${fmt(r.npsha)} m gives only ${fmt(r.npshMargin)} m margin over NPSHr ${fmt(inp.npshr)} m (need ≥ 1 m and ≥ 10 %)` });
      } else if (r.npsha < 0) r.warnings.push({ sev: 'error', key: 'npsh', text: `NPSHa is negative (${fmt(r.npsha)} m): the liquid will flash at the pump suction` });
      else if (r.npsha < 3) r.warnings.push({ sev: 'warning', key: 'npsh', text: `NPSHa is only ${fmt(r.npsha)} m — check against the pump's NPSHr` });
    }
    return r;
  }

  /* ==============================================================================================================
   * Control valve (IEC 60534-2-1 simplified, no piping geometry factor)
   * ============================================================================================================ */
  const VALVE_STYLES = {
    globe: { name: 'Globe (equal %)', FL: 0.9, xT: 0.72, rated: [[0.5, 4], [0.75, 8], [1, 12], [1.5, 28], [2, 50], [3, 110], [4, 195], [6, 400], [8, 640], [10, 1000], [12, 1400], [16, 2400]] },
    ball: { name: 'V-ball / segment', FL: 0.6, xT: 0.3, rated: [[1, 30], [1.5, 70], [2, 120], [3, 300], [4, 560], [6, 1300], [8, 2300], [10, 3700], [12, 5300], [16, 9500]] },
    butterfly: { name: 'Butterfly (60° travel)', FL: 0.7, xT: 0.4, rated: [[2, 60], [3, 150], [4, 300], [6, 800], [8, 1500], [10, 2400], [12, 3600], [14, 5000], [16, 6600], [20, 10500], [24, 15500]] },
  };
  const RANGEABILITY = 50;
  const KV_TO_CV = 1.156;
  /** Equal-percentage travel (%) for Cv at rated Cv. */
  const travel = (cv, rated) => clamp(100 * (1 + Math.log(cv / rated) / Math.log(RANGEABILITY)), 0, 100);

  /**
   * inp = {phase 'L'|'G', m (kg/h), rho (at inlet), P1 (barg), dp (bar), pv (bar a), pc (bar a), k, style, FL, xT,
   * maxFactor (max/normal flow)}.
   */
  function controlValve(inp) {
    const r = { warnings: [] };
    const st = VALVE_STYLES[inp.style] || VALVE_STYLES.globe;
    const FL = inp.FL || st.FL, xT = inp.xT || st.xT;
    r.style = inp.style in VALVE_STYLES ? inp.style : 'globe';
    r.FL = FL; r.xT = xT;
    const P1 = (inp.P1 || 0) + PATM;
    r.P1a = P1;
    const dp = inp.dp;
    if (!(inp.m > 0) || !(inp.rho > 0)) { r.warnings.push({ sev: 'info', text: 'Enter the flow of the line through the valve' }); return r; }
    if (!(dp > 0)) { r.warnings.push({ sev: 'info', text: 'Enter the pressure drop across the valve' }); return r; }
    if (dp >= P1) { r.warnings.push({ sev: 'error', key: 'dp', text: 'The pressure drop is larger than the absolute inlet pressure' }); return r; }
    r.P2a = P1 - dp;
    const kvFor = m => {
      if (inp.phase === 'G') {
        const Fk = (inp.k || 1.4) / 1.4;
        const x = dp / P1;
        const xch = Fk * xT;
        const xe = Math.min(x, xch);
        const Y = Math.max(0.667, 1 - xe / (3 * Fk * xT));
        return { kv: m / (27.3 * Y * Math.sqrt(xe * P1 * inp.rho)), x, xch, Y, choked: x >= xch, Fk };
      }
      const Q = m / inp.rho;
      const SG = inp.rho / 999.1;
      const pv = isNum(inp.pv) ? inp.pv : 0;
      const FF = inp.pc ? 0.96 - 0.28 * Math.sqrt(clamp(pv / inp.pc, 0, 1)) : 0.96;
      const dpCh = FL * FL * (P1 - FF * pv);
      const choked = dp >= dpCh;
      const dpe = choked ? dpCh : dp;
      return { kv: Q * Math.sqrt(SG / dpe), Q, SG, FF, dpCh, choked, dpe, flashing: choked && P1 - dp < pv };
    };
    const n = kvFor(inp.m);
    const mf = inp.maxFactor > 1 ? inp.maxFactor : 1.25;
    const mx = kvFor(inp.m * mf);
    Object.assign(r, n);
    r.kvMax = mx.kv; r.cv = n.kv * KV_TO_CV; r.cvMax = mx.kv * KV_TO_CV; r.maxFactor = mf;
    if (inp.phase !== 'G') {
      if (n.choked) r.warnings.push({ sev: 'warning', key: 'choked', text: n.flashing ? `Choked flow — the liquid FLASHES (P2 ${fmt(r.P2a)} bar a < Pv ${fmt(inp.pv)} bar a): hardened trim / angle valve` : `Choked flow — full CAVITATION (Δp ${fmt(dp)} bar ≥ ${fmt(n.dpCh)} bar): anti-cavitation trim or staged pressure drop` });
      else if (dp > 0.8 * n.dpCh) r.warnings.push({ sev: 'info', key: 'cav', text: `Incipient cavitation likely (Δp is ${fmt(100 * dp / n.dpCh)} % of the choked Δp)` });
    } else if (n.choked) r.warnings.push({ sev: 'warning', key: 'choked', text: `Choked (sonic) flow: x = ${fmt(n.x)} ≥ Fk·xT = ${fmt(n.xch)} — expect high noise` });
    // body size
    const list = st.rated;
    let pick = list.find(([, cv]) => r.cvMax <= cv * Math.pow(RANGEABILITY, -0.1));
    if (!pick) { pick = list[list.length - 1]; r.warnings.push({ sev: 'warning', key: 'size', text: `Cv ${fmt(r.cvMax)} exceeds the largest ${st.name.toLowerCase()} body listed — parallel valves or a larger style` }); }
    r.body = { nps: pick[0], ratedCv: pick[1], openNorm: travel(r.cv, pick[1]), openMax: travel(r.cvMax, pick[1]) };
    if (r.body.openNorm < 20) r.warnings.push({ sev: 'info', key: 'open', text: `Normal opening only ${fmt(r.body.openNorm)} % — poor control at low flow` });
    return r;
  }

  /* ==============================================================================================================
   * Relief valve (API 520 Part I simplified) + API 526 orifices
   * ============================================================================================================ */
  const ORIFICES = [
    ['D', 0.110, '1D2'], ['E', 0.196, '1E2'], ['F', 0.307, '1.5F2'], ['G', 0.503, '1.5G2.5'], ['H', 0.785, '2H3'],
    ['J', 1.287, '3J4'], ['K', 1.838, '3K4'], ['L', 2.853, '4L6'], ['M', 3.60, '4M6'], ['N', 4.34, '4N6'],
    ['P', 6.38, '4P6'], ['Q', 11.05, '6Q8'], ['R', 16.0, '6R8'], ['T', 26.0, '8T10'],
  ].map(([letter, in2, body]) => ({ letter, in2, mm2: in2 * 645.16, body }));

  /**
   * inp = {case 'gas'|'steam'|'liquid', W (kg/h), set (barg), over (%), Pb (barg back pressure), T (°C), mw, k, z,
   * rho (liquid), mu (cP), Kd, Kb, Kc, disc (rupture disc device)}.
   */
  function reliefValve(inp) {
    const r = { warnings: [], kind: inp.case };
    if (!(inp.W > 0)) { r.warnings.push({ sev: 'info', text: 'Enter the required relieving rate' }); return r; }
    if (!isNum(inp.set)) { r.warnings.push({ sev: 'info', text: 'Enter the set pressure' }); return r; }
    const over = isNum(inp.over) ? inp.over : 10;
    const P1g = inp.set * (1 + over / 100) * 100;          // kPa g (set + overpressure)
    const P1 = P1g + 101.325;                                // kPa a
    const Pb = ((inp.Pb || 0) * 100) + 101.325;              // kPa a
    const Kc = inp.Kc || (inp.disc ? 0.9 : 1);
    const Kb = inp.Kb || 1;
    r.P1 = P1; r.P2 = Pb; r.Kc = Kc; r.Kb = Kb; r.over = over;
    if (inp.case === 'liquid') {
      const Kd = inp.Kd || 0.65;
      const G = (inp.rho || 1000) / 999.1;
      const Q = inp.W / (inp.rho || 1000) * 1000 / 60;       // L/min
      const dpk = P1g - (inp.Pb || 0) * 100;
      if (dpk <= 0) { r.warnings.push({ sev: 'error', text: 'Back pressure is above the relieving pressure' }); return r; }
      let Kv = 1, A = 0;
      for (let i = 0; i < 6; i++) {
        A = 11.78 * Q / (Kd * 1 * Kc * Kv) * Math.sqrt(G / dpk);
        const Re = Q * 18800 * G / ((inp.mu || 1) * Math.sqrt(A));
        Kv = clamp(1 / (0.9935 + 2.878 / Math.sqrt(Re) + 342.75 / Math.pow(Re, 1.5)), 0.3, 1);
        r.Re = Re;
      }
      Object.assign(r, { A, Kd, Kv, Q, G, formula: 'liquid' });
    } else if (inp.case === 'steam') {
      const Kd = inp.Kd || 0.975;
      const KN = P1 <= 10339 ? 1 : (0.02764 * P1 - 1000) / (0.03324 * P1 - 1061);
      const A = 190.5 * inp.W / (P1 * Kd * KN * 1 * Kb * Kc);
      Object.assign(r, { A, Kd, KN, KSH: 1, formula: 'steam' });
      if (inp.T && inp.T > waterTsat(P1 / 100) + 5) r.warnings.push({ sev: 'info', text: 'Superheated steam: KSH = 1 assumed (conservative)' });
    } else {
      const k = inp.k || 1.4, Kd = inp.Kd || 0.975, M = inp.mw || 29, Z = inp.z || 1, T = (isNum(inp.T) ? inp.T : 20) + 273.15;
      const crit = Math.pow(2 / (k + 1), k / (k - 1));
      const C = 0.03948 * Math.sqrt(k * Math.pow(2 / (k + 1), (k + 1) / (k - 1)));
      let A;
      if (Pb / P1 <= crit) {
        A = inp.W / (C * Kd * P1 * Kb * Kc) * Math.sqrt(T * Z / M);
        r.formula = 'critical';
      } else {
        const rr = Pb / P1;
        const F2 = Math.sqrt((k / (k - 1)) * Math.pow(rr, 2 / k) * ((1 - Math.pow(rr, (k - 1) / k)) / (1 - rr)));
        A = inp.W / (735 * F2 * Kd * Kc) * Math.sqrt(Z * T / (M * P1 * (P1 - Pb)));
        r.formula = 'subcritical'; r.F2 = F2;
      }
      Object.assign(r, { A, Kd, C, k, M, Z, Tk: T, crit });
    }
    r.Ain2 = r.A / 645.16;
    let o = ORIFICES.find(x => x.mm2 >= r.A);
    if (!o) {
      const T = ORIFICES[ORIFICES.length - 1];
      const n = Math.ceil(r.A / T.mm2);
      r.multiple = n;
      o = T;
      r.warnings.push({ sev: 'warning', key: 'big', text: `Required area ${fmt(r.A)} mm² exceeds a T orifice — ${n} × T valves (or a pilot / larger device)` });
    }
    r.orifice = o;
    r.util = r.A / (o.mm2 * (r.multiple || 1)) * 100;
    if (inp.disc && !inp.Kc) r.warnings.push({ sev: 'info', text: 'Rupture disc upstream: Kc = 0.9' });
    return r;
  }

  /* ==============================================================================================================
   * Heat exchanger
   * ============================================================================================================ */
  /** Duty (kW) of one side: m kg/h, cp kJ/kg·K, Tin/Tout °C, latent kJ/kg (phase change, + condensation). */
  function sideDuty(m, cp, Tin, Tout, latent) {
    if (!(m > 0) || !isNum(Tin) || !isNum(Tout)) return null;
    return m / 3600 * ((cp || 4.18) * (Tout - Tin) + (latent || 0));
  }
  /** Counter-current LMTD (K). Returns {lmtd, dt1, dt2, cross}. */
  function lmtd(Thi, Tho, Tci, Tco, parallel) {
    const dt1 = parallel ? Thi - Tci : Thi - Tco;
    const dt2 = parallel ? Tho - Tco : Tho - Tci;
    if (!(dt1 > 0) || !(dt2 > 0)) return { lmtd: null, dt1, dt2, cross: true };
    const l = Math.abs(dt1 - dt2) < 1e-6 ? dt1 : (dt1 - dt2) / Math.log(dt1 / dt2);
    return { lmtd: l, dt1, dt2, cross: false };
  }
  // typical overall U (W/m²·K)
  const U_TYPICAL = {
    LL: { name: 'Liquid — liquid', U: 500 },
    steamL: { name: 'Condensing steam — liquid', U: 1000 },
    condensing: { name: 'Condensing vapour — water', U: 800 },
    GL: { name: 'Gas — liquid', U: 150 },
    GG: { name: 'Gas — gas', U: 50 },
    viscous: { name: 'Viscous liquid — liquid', U: 150 },
    jacket: { name: 'Jacketed vessel', U: 300 },
    air: { name: 'Air cooler (bare-tube basis)', U: 400 },
  };

  PID.ProcCalc = {
    G, PATM, R, FLUIDS, FLUID, FLUID_GROUPS, matchFluid, lineNoService, properties, waterTsat, waterPv, waterRho, waterHv,
    Units, fmt, num, isNum,
    PIPE, SIZES, SCHEDULES, MATERIALS, sizeByNps, sizeByDn, pipeID, wall, parseSize, sizeLabel, sizeStyleOf,
    friction, hydraulics, SERVICES, limits, erosional, ERO_C, sizeLine,
    MOTORS, motorFor, pump,
    VALVE_STYLES, KV_TO_CV, RANGEABILITY, controlValve,
    ORIFICES, reliefValve,
    sideDuty, lmtd, U_TYPICAL,
  };
})(window.PID);
