// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Regression tests for the 2026-12 self-audit LOW findings ENGINE-02/03/04 and RWAPAY-02/06/07.
// Run: forge test --match-path 'contracts-v4/test/audit-2026-12-lows/*'

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {MarketEngineFixture, MarketEngineCoreHarness} from "../market-engine/MarketEngineCore.t.sol";
import {EngineTestAdapter, EngineTestMark, EngineTestToken} from "../market-engine/MarketEngineTestMocks.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMarketPolicy} from "../../src/vaults/MintwareMarketPolicy.sol";
import {AaveV3YieldAdapter} from "../../src/vaults/AaveV3YieldAdapter.sol";
import {IPoolAddressesProvider, ReserveConfigurationMap} from "../../src/vaults/aave/IAaveV3.sol";
import {MintwareYieldVault} from "../../src/payments/MintwareYieldVault.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";
import {MintwareWeightedDistributor} from "../../src/MintwareWeightedDistributor.sol";
import {EarnAdapter} from "../payments/MintwareYieldVault.t.sol";
import {WrapperIssuerFixture} from "../rwa/MintwareRwaWrapper.t.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

// ── ENGINE-02 ────────────────────────────────────────────────────────────────

contract LowsEngine02RecallIdle is MarketEngineFixture {
    function test_strangerCannotRecallIdle_evenWhilePaused() public {
        _deposit(alice, 100e18, 100e18);
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        engine.recallIdle(type(uint256).max, type(uint256).max);
        engine.pause();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        engine.recallIdle(1, 1);
        assertEq(adapter0.totalAssets(), 100e18);
        assertEq(adapter1.totalAssets(), 100e18);
    }

    function test_ownerCanRecall_includingWhilePaused() public {
        _deposit(alice, 100e18, 100e18);
        engine.pause();
        engine.recallIdle(40e18, 0);
        assertEq(adapter0.totalAssets(), 60e18);
        assertEq(token0.balanceOf(address(engine)), 40e18);
    }

    function test_confirmedKeeperCanRecall_pendingCannot() public {
        _deposit(alice, 100e18, 100e18);
        address bot = makeAddr("bot");
        MintwareMarketLifecycleModule(address(engine)).keeperConfigure(0, uint160(bot), 0);
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, bot));
        engine.recallIdle(1, 0); // still only pending
        vm.warp(block.timestamp + 48 hours);
        MintwareMarketLifecycleModule(address(engine)).keeperConfigure(0, 0, 1);
        vm.prank(bot);
        engine.recallIdle(10e18, 0);
        assertEq(adapter0.totalAssets(), 90e18);
    }

    function test_holderExitStillRecallsItsOwnShare() public {
        _deposit(alice, 100e18, 100e18);
        uint256 shares = engine.balanceOf(alice);
        uint256 b0 = token0.balanceOf(alice);
        vm.prank(alice);
        engine.withdraw(shares / 2, alice, 0, 0);
        assertApproxEqAbs(token0.balanceOf(alice) - b0, 50e18, 2);
    }
}

// ── ENGINE-03 ────────────────────────────────────────────────────────────────

/// Token that reverts on zero-value transfers.
contract LowsNoZeroToken is ERC20 {
    constructor() ERC20("X", "X") {}
    function mint(address to, uint256 a) external { _mint(to, a); }
    function _update(address from, address to, uint256 amount) internal override {
        if (from != address(0) && to != address(0)) require(amount != 0, "zero transfer");
        super._update(from, to, amount);
    }
}

contract LowsEngine03ZeroTransferToken is Test {
    PoolManager pm;
    EngineTestToken quote;
    LowsNoZeroToken quirky;
    MarketEngineCoreHarness engine;
    EngineTestAdapter adapter0;
    EngineTestAdapter adapter1;
    address alice = makeAddr("alice");

    function setUp() public {
        MintwareMarketPolicy marketPolicy = new MintwareMarketPolicy(address(this));
        pm = new PoolManager(address(this));
        quote = new EngineTestToken("Q", "Q", 18);
        quirky = new LowsNoZeroToken();
        (address t0, address t1) = address(quote) < address(quirky)
            ? (address(quote), address(quirky)) : (address(quirky), address(quote));
        PoolKey memory key = PoolKey(Currency.wrap(t0), Currency.wrap(t1), 3000, 60, IHooks(address(0)));
        pm.initialize(key, 79228162514264337593543950336);
        EngineTestMark mark = new EngineTestMark(address(quirky), address(quote));
        MintwareMarketLifecycleModule module = new MintwareMarketLifecycleModule();
        MintwareMarketEngineCore.MarketConfig memory c;
        c.poolManager = address(pm); c.poolKey = key; c.quoteAsset = address(quote); c.nonQuoteMark = address(mark);
        c.lifecycleModule = address(module); c.policy = address(marketPolicy); c.initialOwner = address(this);
        c.tickLower = -600; c.tickUpper = 600; c.maxMarkAge = 1 days; c.maxSpotMarkDeviationBps = 500;
        c.minInitialContribution = 1e18; c.principalCap = 1_000_000e18; c.maxPositionBps = 8000;
        c.recenterEdgeTicks = 120; c.maxRecenterTickMove = 600; c.recenterCooldown = 1 hours;
        engine = new MarketEngineCoreHarness(c, address(module).codehash);
        adapter0 = new EngineTestAdapter(IERC20(t0)); adapter1 = new EngineTestAdapter(IERC20(t1));
        adapter0.bind(address(engine)); adapter1.bind(address(engine));
        engine.configureAdapters(address(adapter0), address(adapter1));
        engine.activate();
        quote.mint(alice, 1000e18); quirky.mint(alice, 1000e18);
        vm.startPrank(alice);
        quote.approve(address(engine), type(uint256).max); quirky.approve(address(engine), type(uint256).max);
        vm.stopPrank();
    }

    function test_zeroTransferRevertingLegIsDelivered() public {
        bool quoteIs0 = address(quote) < address(quirky);
        vm.startPrank(alice);
        engine.deposit(quoteIs0 ? 100e18 : 0, quoteIs0 ? 0 : 100e18, 1);
        engine.deposit(quoteIs0 ? 0 : 100e18, quoteIs0 ? 100e18 : 0, 1);
        uint256 shares = engine.balanceOf(alice);
        uint256 q0 = quote.balanceOf(alice);
        uint256 x0 = quirky.balanceOf(alice);
        (uint256 burned,,) = engine.withdraw(shares, alice, 0, 0);
        vm.stopPrank();
        assertEq(burned, shares, "complete exit burns all shares");
        assertEq(engine.balanceOf(alice), 0);
        assertApproxEqAbs(quote.balanceOf(alice) - q0, 100e18, 2);
        assertApproxEqAbs(quirky.balanceOf(alice) - x0, 100e18, 2);
    }

    /// A quirky leg with nothing owed is never transferred (zero payouts are skipped).
    function test_singleLegHolderExitsWithoutTouchingQuirkyToken() public {
        bool quoteIs0 = address(quote) < address(quirky);
        vm.startPrank(alice);
        engine.deposit(quoteIs0 ? 100e18 : 0, quoteIs0 ? 0 : 100e18, 1);
        uint256 shares = engine.balanceOf(alice);
        (uint256 burned,,) = engine.withdraw(shares, alice, 0, 0);
        vm.stopPrank();
        assertEq(burned, shares);
    }
}

// ── ENGINE-04 ────────────────────────────────────────────────────────────────

/// aToken with Aave's scaled/index split: balances are stored scaled; `totalSupply` is index-applied.
contract CapAToken {
    address public immutable UNDERLYING_ASSET_ADDRESS;
    address public immutable POOL;
    mapping(address => uint256) public scaledBalanceOf;
    uint256 public scaledTotalSupply;
    constructor(address u, address p) { UNDERLYING_ASSET_ADDRESS = u; POOL = p; }
    function index() internal view returns (uint256) { return CapAavePool(POOL).index(); }
    function balanceOf(address a) external view returns (uint256) { return scaledBalanceOf[a] * index() / 1e27; }
    function totalSupply() external view returns (uint256) { return scaledTotalSupply * index() / 1e27; }
    function mintScaled(address to, uint256 s) external { require(msg.sender == POOL); scaledBalanceOf[to] += s; scaledTotalSupply += s; }
    function seed(uint256 s) external { scaledTotalSupply += s; }
}

/// Aave v3 pool stand-in enforcing the real supply-cap predicate (ValidationLogic.validateSupply).
contract CapAavePool {
    uint256 public index = 1.05e27;
    uint256 public accruedToTreasury;
    uint256 public config;
    bool public reserveDataBroken;
    CapAToken public aToken;
    address public asset;

    function getPool() external view returns (address) { return address(this); }
    function init(address a, CapAToken t) external { asset = a; aToken = t; }
    function setCap(uint256 capTokens, uint256 decimals) external {
        config = (1 << 56) | (decimals << 48) | (capTokens << 116);
    }
    function setAccrued(uint256 a) external { accruedToTreasury = a; }
    function setReserveDataBroken(bool b) external { reserveDataBroken = b; }
    function getConfiguration(address) external view returns (ReserveConfigurationMap memory) {
        return ReserveConfigurationMap(config);
    }
    function getReserveNormalizedIncome(address) external view returns (uint256) { return index; }
    function getReserveData(address) external view returns (uint256[15] memory d) {
        require(!reserveDataBroken, "broken");
        d[0] = config;
        d[1] = index;
        d[8] = uint256(uint160(address(aToken)));
        d[12] = accruedToTreasury;
    }
    function _rayMul(uint256 a, uint256 b) internal pure returns (uint256) { return (a * b + 5e26) / 1e27; }
    function supply(address a, uint256 amount, address onBehalfOf, uint16) external {
        uint256 cap = (config >> 116) & 0xFFFFFFFFF;
        uint256 dec = (config >> 48) & 0xFF;
        require(
            cap == 0 || _rayMul(aToken.scaledTotalSupply() + accruedToTreasury, index) + amount <= cap * 10 ** dec,
            "SUPPLY_CAP_EXCEEDED"
        );
        IERC20(a).transferFrom(msg.sender, address(aToken), amount);
        aToken.mintScaled(onBehalfOf, amount * 1e27 / index);
    }
    function withdraw(address, uint256, address) external pure returns (uint256) { return 0; }
}

contract LowsEngine04AaveSupplyCap is Test {
    MockERC20 usdc;
    CapAavePool pool;
    CapAToken aUsdc;
    AaveV3YieldAdapter adapter;

    function setUp() public {
        usdc = new MockERC20("USDC", "USDC", 6);
        pool = new CapAavePool();
        aUsdc = new CapAToken(address(usdc), address(pool));
        pool.init(address(usdc), aUsdc);
        pool.setCap(1_000_000, 6); // 1M USDC cap
        adapter = new AaveV3YieldAdapter(
            IPoolAddressesProvider(address(pool)), address(usdc), address(aUsdc), address(this), address(this)
        );
        usdc.mint(address(this), 10_000_000e6);
        usdc.approve(address(adapter), type(uint256).max);
        // Reserve near its cap: 950k scaled supplied at index 1.05 (= 997,500 USDC) + 1,000 scaled accrued to treasury.
        aUsdc.seed(950_000e6);
        pool.setAccrued(1_000e6);
    }

    function test_headroomCountsAccruedToTreasury_andFullHeadroomSupplies() public {
        uint256 used = (uint256(951_000e6) * 1.05e27 + 5e26) / 1e27; // 998,550 USDC
        uint256 expected = 1_000_000e6 - used;
        assertEq(adapter.maxSuppliable(), expected);
        // The old aToken.totalSupply() basis ignored the 1,050 USDC of treasury accrual.
        assertGt(1_000_000e6 - aUsdc.totalSupply(), expected);

        adapter.deposit(expected); // supplying exactly the reported headroom passes Aave's check
        // Scaled-mint rounding can leave a wei of headroom; one past the reported headroom must fail.
        uint256 m = adapter.maxSuppliable();
        assertLe(m, 1);
        vm.expectRevert(bytes("SUPPLY_CAP_EXCEEDED"));
        adapter.deposit(m + 1);
    }

    function test_oldOverestimateWouldRevert() public {
        uint256 oldHeadroom = 1_000_000e6 - aUsdc.totalSupply();
        vm.expectRevert(bytes("SUPPLY_CAP_EXCEEDED"));
        adapter.deposit(oldHeadroom);
    }

    function test_atOrOverCap_isZero() public {
        pool.setAccrued(5_000e6);
        assertEq(adapter.maxSuppliable(), 0);
    }

    function test_unreadableReserveData_failsToZero() public {
        pool.setReserveDataBroken(true);
        assertEq(adapter.maxSuppliable(), 0);
    }

    function test_uncapped_isUnbounded() public {
        pool.setCap(0, 6);
        assertEq(adapter.maxSuppliable(), type(uint256).max);
    }
}

// ── RWAPAY-02 ────────────────────────────────────────────────────────────────

contract LowsRwaPay02RefillEvent is Test {
    event Refilled(bytes32 indexed refillId, address indexed member, address indexed destination, uint256 delivered, uint256 sharesBurned);

    MockERC20 token;
    EarnAdapter adapter;
    MintwareYieldVault vault;
    MintwarePaymentGateway gateway;
    address alice = address(0xA11CE);
    address buffer = address(0xCAFE);

    function setUp() public {
        token = new MockERC20("USD", "USD", 6);
        adapter = new EarnAdapter(token);
        vault = new MintwareYieldVault(address(token), address(adapter), address(this));
        gateway = new MintwarePaymentGateway(address(vault), address(this));
        vault.setGateway(address(gateway));
        token.mint(alice, 1_000e6);
        vm.startPrank(alice);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(1_000e6, alice);
        gateway.proposeBuffer(buffer);
        vm.stopPrank();
        vm.warp(200_000);
        vm.prank(alice);
        gateway.acceptBuffer();
    }

    function _reportedBurn() internal returns (uint256 reported, bool found) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("Refilled(bytes32,address,address,uint256,uint256)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(gateway) && logs[i].topics[0] == sig) {
                (, reported) = abi.decode(logs[i].data, (uint256, uint256));
                found = true;
            }
        }
    }

    function test_partialRefillEmitsActualBurn() public {
        adapter.setLiquid(100e6);
        uint256 before = vault.balanceOf(alice);
        uint256 req = vault.convertToShares(500e6);
        vm.recordLogs();
        assertEq(gateway.refill(bytes32(uint256(1)), alice, req), 100e6);
        (uint256 reported, bool found) = _reportedBurn();
        assertTrue(found);
        assertEq(reported, before - vault.balanceOf(alice));
        assertLt(reported, req);
    }

    function test_fullRefillEmitsRequestedBurn() public {
        uint256 before = vault.balanceOf(alice);
        uint256 req = vault.convertToShares(100e6);
        vm.recordLogs();
        gateway.refill(bytes32(uint256(2)), alice, req);
        (uint256 reported,) = _reportedBurn();
        assertEq(reported, before - vault.balanceOf(alice));
        assertEq(reported, req);
    }
}

// ── RWAPAY-06 ────────────────────────────────────────────────────────────────

contract LowsRwaPay06FulfilDonation is Test {
    WrapperIssuerFixture token;
    MintwareRwaWrapper w;
    address alice = address(0xa);
    address bob = address(0xb);

    function setUp() public {
        token = new WrapperIssuerFixture();
        w = new MintwareRwaWrapper(address(token), address(this), token.pauseStatus.selector, token.frozen.selector, true,
            MintwareRwaWrapper.Admission(true, address(0xfee), token.eligible.selector, bytes4(0), token.isRebasing.selector),
            MintwareRwaWrapper.RedemptionMode.Async);
        token.setEligible(address(this)); token.setEligible(address(w)); token.setEligible(bob);
        w.proposeAddition(address(this)); vm.warp(block.timestamp + 48 hours); w.confirmAddition(address(this));
        token.issue(address(this), 10000); token.approve(address(w), type(uint256).max);
        w.deposit(1000, alice);
        token.issue(bob, 10);
        vm.prank(alice); w.requestRedeem(500, alice, alice);
        token.seize(address(w), 250); // shortfall: backing 750 vs 1000 supply
    }

    function test_donationCannotGriefFulfil_andEarmarkIsLiveQuote() public {
        uint256 quote = w.convertToAssets(500);
        assertEq(quote, 375);
        vm.prank(bob); token.transfer(address(w), 2);
        uint256 live = w.convertToAssets(500);
        assertGe(live, quote);
        w.fulfillRedeem(alice, 500, quote);
        assertEq(w.claimableRedeemAssets(alice), live, "earmark is the live quote, not the issuer's argument");
    }

    function test_floorAboveQuoteReverts() public {
        vm.expectRevert(MintwareRwaWrapper.InvalidAmount.selector);
        w.fulfillRedeem(alice, 500, 376);
    }
}

// ── RWAPAY-07 ────────────────────────────────────────────────────────────────

contract LowsRwaPay07PauseWindow is Test {
    MintwareWeightedDistributor d;
    MockERC20 t0;
    uint256 oraclePk = 0xA11;
    address alice = address(0xA11CE);
    bytes32 vid = keccak256("vault");
    bytes32[] proof;

    function setUp() public {
        d = new MintwareWeightedDistributor(vm.addr(oraclePk), address(this));
        t0 = new MockERC20("T0", "T0", 6);
        d.registerVault(vid, address(t0), address(0));
        t0.mint(address(this), 100e6);
        t0.approve(address(d), type(uint256).max);
        d.fundFees(vid, 100e6, 0);
        vm.warp(block.timestamp + 7 days);
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(alice, uint256(100e6), uint256(0)))));
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = d.getEpochRootDigest(vid, 1, leaf, 100e6, 0, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(oraclePk, digest);
        d.closeEpoch(vid, leaf, 100e6, 0, abi.encodePacked(r, s, v), deadline);
    }

    function test_pauseThroughWindowCannotSweepAllocation() public {
        (,,,,,,,, uint256 expiry,,,) = d.epochs(vid, 1);
        d.setMaxPauseDuration(0);
        d.pause();
        vm.warp(block.timestamp + 91 days);
        d.unpause();
        assertEq(d.totalPausedTime(), 91 days);
        vm.expectRevert(MintwareWeightedDistributor.EpochNotExpired.selector);
        d.sweep(vid, 1);
        vm.prank(alice);
        d.claim(vid, 1, 100e6, 0, proof);
        assertEq(t0.balanceOf(alice), 100e6);
        // Sweep becomes available only after the nominal expiry plus the paused time.
        vm.warp(expiry + 91 days);
        vm.expectRevert(MintwareWeightedDistributor.EpochNotExpired.selector);
        d.sweep(vid, 1);
        vm.warp(expiry + 91 days + 1);
        d.sweep(vid, 1);
    }

    function test_unpausedEpochSweepsOnNominalExpiry() public {
        (,,,,,,,, uint256 expiry,,,) = d.epochs(vid, 1);
        vm.warp(expiry);
        vm.expectRevert(MintwareWeightedDistributor.EpochNotExpired.selector);
        d.sweep(vid, 1);
        vm.warp(expiry + 1);
        d.sweep(vid, 1);
        assertEq(t0.balanceOf(address(this)), 100e6);
    }

    function test_autoHealUnpauseAlsoMetered() public {
        d.pause();
        vm.warp(block.timestamp + 30 days);
        d.unpauseAfterTimeout();
        assertEq(d.totalPausedTime(), 30 days);
    }

    function test_pauseBeforeCloseDoesNotExtendLaterEpoch() public {
        // Pause time accrued before an epoch closes does not delay that epoch's sweep.
        d.pause();
        vm.warp(block.timestamp + 10 days);
        d.unpause();
        t0.mint(address(this), 50e6);
        d.fundFees(vid, 50e6, 0);
        vm.warp(block.timestamp + 7 days);
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(alice, uint256(50e6), uint256(0)))));
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = d.getEpochRootDigest(vid, 2, leaf, 50e6, 0, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(oraclePk, digest);
        d.closeEpoch(vid, leaf, 50e6, 0, abi.encodePacked(r, s, v), deadline);
        (,,,,,,,, uint256 expiry,,,) = d.epochs(vid, 2);
        vm.warp(expiry + 1);
        d.sweep(vid, 2);
    }
}
