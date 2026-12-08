/**
 * The public grid of order totals, for the deploy scripts, the checks, the tests and the benchmarks.
 *
 * Chain.makeOrder accepts only a total (as sent, before the gas stipend is taken out of it) that is a
 * positive multiple of GRID_WEI, Chain's constructor argument (0: no grid). The three dApps round the
 * item total of an order to GRID_USD (utils/orderGrid.js of each), 5 U$ by default; 1 U$ = 10^15 wei
 * (utils/priceUtils.js), so the default is 5 x 10^15 wei.
 *
 *   GRID_WEI=<wei>   the grid of a deployment. Required on any network but hardhat and localhost, as
 *                    NOTE_GAS is: the grid is fixed until the next deployment and must be the one the
 *                    dApps use. GRID_WEI=0 deploys a Chain without a grid.
 */

const { LOCAL_NETWORKS } = require("./settlement_fee");

const WEI_PER_DOLLAR = 10n ** 15n;
const DEFAULT_GRID_USD = 5n;
const DEFAULT_GRID_WEI = DEFAULT_GRID_USD * WEI_PER_DOLLAR;

function gridWeiFromEnv(network) {
  const raw = process.env.GRID_WEI;
  if (raw === undefined || raw.trim() === "") {
    if (network !== undefined && !LOCAL_NETWORKS.includes(network)) {
      throw new Error(`GRID_WEI is not set. On "${network}" it must be given (GRID_WEI=<wei>, 0 for no grid): ` +
        `it is fixed until the next deployment and must match the dApps' GRID_USD (default ${DEFAULT_GRID_WEI} wei = ${DEFAULT_GRID_USD} U$).`);
    }
    return DEFAULT_GRID_WEI;
  }
  if (!/^\d+$/.test(raw.trim())) throw new Error(`GRID_WEI="${raw}" is not a whole number of wei`);
  return BigInt(raw.trim());
}

module.exports = { WEI_PER_DOLLAR, DEFAULT_GRID_USD, DEFAULT_GRID_WEI, gridWeiFromEnv };
