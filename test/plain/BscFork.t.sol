// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Test, console} from "forge-std/Test.sol";
import {VenusPriceSource} from "../../contracts/VenusPriceSource.sol";
import {UsEquityCalendar} from "../../contracts/UsEquityCalendar.sol";
import {IResilientOracle} from "../../contracts/interfaces/IResilientOracle.sol";

interface ITokenView {
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
}

interface IVTokenView {
    function underlying() external view returns (address);
    function comptroller() external view returns (address);
}

interface IComptrollerView {
    function oracle() external view returns (address);
    function markets(address) external view returns (bool, uint256, bool, uint256, uint256, uint96, bool);
}

/// Read-only checks against BSC, on a local fork. Nothing is sent to any network.
/// Runs only with VIGIL_FORK=1. Needs the public RPCs to be reachable.
contract BscForkTest is Test {
    string internal config;

    function setUp() public {
        vm.skip(!vm.envOr("VIGIL_FORK", false));
        config = vm.readFile("contracts/config/bsc-mainnet.json");
    }

    function _addr(string memory key) internal view returns (address) {
        return vm.parseJsonAddress(config, key);
    }

    function _uint(string memory key) internal view returns (uint256) {
        return vm.parseJsonUint(config, key);
    }

    function _mainnet() internal {
        vm.createSelectFork(vm.envOr("BSC_RPC_URL", string("https://bsc-rpc.publicnode.com")));
        assertEq(block.chainid, 56);
        console.log("mainnet block", block.number);
        console.log("timestamp", block.timestamp);
    }

    function _source() internal returns (VenusPriceSource) {
        return new VenusPriceSource(
            _addr(".venus.resilientOracle"),
            _addr(".tokens.TSLAB.address"),
            address(new UsEquityCalendar(1, 4, false)),
            _uint(".venusPriceSource.maxJumpBps"),
            _uint(".venusPriceSource.jumpConfirmDelaySeconds"),
            _uint(".venusPriceSource.maxUnchangedOpenSeconds"),
            false
        );
    }

    function test_fork_mainnetAddressesMatchTheConfig() public {
        _mainnet();
        address tslab = _addr(".tokens.TSLAB.address");
        address usdt = _addr(".tokens.USDT.address");
        address vtslab = _addr(".venus.vTSLAB");
        address comptroller = _addr(".venus.comptroller");

        assertEq(ITokenView(tslab).symbol(), "TSLAB");
        assertEq(ITokenView(tslab).decimals(), 18);
        assertEq(ITokenView(usdt).symbol(), "USDT");
        assertEq(ITokenView(usdt).decimals(), 18);
        assertEq(ITokenView(vtslab).symbol(), "vTSLAB");
        assertEq(IVTokenView(vtslab).underlying(), tslab);
        assertEq(IVTokenView(vtslab).comptroller(), comptroller);
        assertEq(IComptrollerView(comptroller).oracle(), _addr(".venus.resilientOracle"));

        (bool listed, uint256 cf,, uint256 lt, uint256 incentive,,) = IComptrollerView(comptroller).markets(vtslab);
        assertTrue(listed);
        assertEq(cf, _uint(".venus.collateralFactorBps") * 1e14);
        assertEq(lt, _uint(".venus.liquidationThresholdBps") * 1e14);
        assertEq(incentive, _uint(".venus.liquidationIncentiveBps") * 1e14);
    }

    function test_fork_mainnetSourceReadsTslabAndCannotBeOverridden() public {
        _mainnet();
        uint256 raw = IResilientOracle(_addr(".venus.resilientOracle")).getPrice(_addr(".tokens.TSLAB.address"));
        VenusPriceSource source = _source();
        (uint64 cents, bool ok, bool confirmed,) = source.read();
        console.log("oracle price (18 dec)", raw);
        console.log("price in cents", cents);
        assertTrue(ok && confirmed);
        assertEq(cents, raw / 1e16);

        vm.expectRevert(VenusPriceSource.DemoDisabled.selector);
        source.setPriceOverride(5_000);
    }

    function test_fork_mainnetOldPriceIsRejected() public {
        _mainnet();
        VenusPriceSource source = _source();
        vm.warp(block.timestamp + 1 days);
        // Venus itself reverts once its feed is older than its own max age.
        (bool venusAnswers,) = _addr(".venus.resilientOracle")
            .staticcall(abi.encodeCall(IResilientOracle.getPrice, (_addr(".tokens.TSLAB.address"))));
        assertFalse(venusAnswers);
        (uint64 cents, bool ok,,) = source.read();
        assertFalse(ok);
        assertEq(cents, 0);
    }

    function test_fork_mainnetFeedsRefuseOurContracts() public {
        _mainnet();
        // Feeds behind Venus's TSLAB main and pivot sources at the checked block.
        address[2] memory feeds =
            [0x63950C265e7CDB4016bA60C288c46291C0148ce2, 0xe1bc21701Bc8FFa39DaecDb8f58263C1d5e1c0bc];
        for (uint256 i = 0; i < feeds.length; i++) {
            (bool success,) = feeds[i].staticcall(abi.encodeWithSignature("latestRoundData()"));
            assertFalse(success);
        }
    }

    function test_fork_mainnetCalendarSession() public {
        _mainnet();
        UsEquityCalendar calendar = new UsEquityCalendar(1, 4, false);
        console.log("NYSE open", calendar.isOpen());
        console.log("in pre-close window", calendar.inPreCloseWindow());
        assertTrue(calendar.isCovered());
    }

    function test_fork_testnetPriceHasNoTimestamp() public {
        vm.createSelectFork(vm.envOr("BSC_TESTNET_RPC_URL", string("https://bsc-testnet-rpc.publicnode.com")));
        assertEq(block.chainid, 97);
        console.log("testnet block", block.number);
        VenusPriceSource source = new VenusPriceSource(
            0x3cD69251D04A28d887Ac14cbe2E14c52F3D57823,
            0x10d63B1203E5A0719AbbE927C8BFc87135b2F129,
            address(0),
            1500,
            600,
            0,
            true
        );
        (uint64 cents, bool ok,,) = source.read();
        console.log("testnet price in cents", cents);
        assertTrue(ok);
        assertEq(cents, 40_000);
        // A year later the same static price is still served: staleness is not detectable here.
        vm.warp(block.timestamp + 365 days);
        bool stale;
        (cents, ok,, stale) = source.read();
        assertTrue(ok && !stale);
    }
}
