import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin],
  solidity: {
    version: '0.8.27',
    settings: {
      evmVersion: 'cancun',
      optimizer: { enabled: true, runs: 200 },
    },
  },
  // Coverage is reported for the product contracts. Test sources (test/**/*.sol, which holds the
  // mocks used only by tests) are never instrumented by Hardhat; the gate prototypes are left out here.
  coverage: { skipFiles: ['contracts/prototypes/**'] },
  test: { solidity: { fuzz: { runs: 1000 } } },
  networks: {
    bscTestnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 97,
      url: 'https://bsc-testnet-rpc.publicnode.com',
      accounts: [configVariable('DEPLOYER_PRIVATE_KEY')],
    },
  },
});
