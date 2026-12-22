// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {AgenticLandInstallHarness} from "./AgenticLandInstallHarness.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PermissionsAdapterFactory} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/PermissionsAdapterFactory.sol";
import {PermissionsAdapter} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/PermissionsAdapter.sol";
import {PermissionFlags} from "@uniswap/v4-periphery-permissioned/src/hooks/permissionedPools/libraries/PermissionFlags.sol";
import {IV4Router} from "@uniswap/v4-periphery-permissioned/src/interfaces/IV4Router.sol";
import {Actions} from "@uniswap/v4-periphery-permissioned/src/libraries/Actions.sol";
import {MintwareRwaAppraisalHook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {MintwareOwnedPoolMarketEngine} from "../../src/vaults/MintwareOwnedPoolMarketEngine.sol";
import {MintwareMarketEngineCore} from "../../src/vaults/MintwareMarketEngineCore.sol";
import {MintwareMarketLifecycleModule} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareIdleYieldAdapter} from "../../src/vaults/MintwareIdleYieldAdapter.sol";
import {MWV4Settlement} from "../../src/lib/MWV4Settlement.sol";
import {MWMarketValuation} from "../../src/lib/MWMarketValuation.sol";
import {OwnedIssuerToken, IssuerAllowlist, PermissionedRoutingEntrypoint, ForgedPrincipalRouter} from "../rwa/OwnedPoolFixtures.sol";

/// @notice Synthetic property/checker; real Base Sepolia manager and quote. Fork only.
contract AgenticLandNoteOwnedPoolTest is AgenticLandInstallHarness {
    using stdJson for string;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    IPoolManager manager;
    PermissionsAdapterFactory factory;
    PermissionsAdapter adapter;
    IssuerAllowlist checker;
    OwnedIssuerToken property;
    IERC20 usdc;
    MintwareRwaAppraisalHook hook;
    MintwareOwnedPoolMarketEngine engine;
    PermissionedRoutingEntrypoint router;
    MintwareIdleYieldAdapter idle0;
    MintwareIdleYieldAdapter idle1;
    PoolKey key;
    address alice = makeAddr("qualified holder");
    address bob = makeAddr("swap only");
    int24 initialTick;

    function propertyFirst() internal view returns (bool) { return address(adapter)<USDC; }
    function setUp() public {
        if(bytes(vm.envOr("BASE_SEPOLIA_RPC_URL",string(""))).length==0) vm.skip(true,"BASE_SEPOLIA_RPC_URL is unset");
        vm.createSelectFork(vm.envString("BASE_SEPOLIA_RPC_URL"));
        json=vm.readFile(string.concat(vm.projectRoot(),"/contracts-v4/test/fork/AgenticLandNoteOwnedPool.json"));
        assertEq(block.chainid,json.readUint(".package.chainId"));
        assertEq(MANAGER,json.readAddress(".package.poolManager"));
        assertEq(MANAGER.codehash,0x03c45db6d09b14da7c1f7239a5a49697f976d395277e6d2acb6fbed3f9e0249f);
        assertEq(USDC,json.readAddress(".package.quote.address"));
        assertEq(IERC20Metadata(USDC).symbol(),"USDC"); assertEq(IERC20Metadata(USDC).decimals(),6);
        manager=IPoolManager(MANAGER); usdc=IERC20(USDC);
        // Fixture placeholders are installed locally, never assumed to be real issuer contracts.
        deployCodeTo("OwnedPoolFixtures.sol:OwnedIssuerToken",abi.encode(uint8(18),true),json.readAddress(".package.asset.address"));
        property=OwnedIssuerToken(json.readAddress(".package.asset.address"));
        deployCodeTo("OwnedPoolFixtures.sol:IssuerAllowlist","",json.readAddress(".package.permissions.allowlistChecker"));
        checker=IssuerAllowlist(json.readAddress(".package.permissions.allowlistChecker"));
        factory=new PermissionsAdapterFactory(MANAGER);
        adapter=PermissionsAdapter(factory.createPermissionsAdapter(property,address(this),checker));
        property.setEligible(address(this),true); property.setEligible(address(adapter),true); property.mint(address(this),1);
        uint256 price=vm.parseUint(json.readString(".package.initialAppraisal.priceQuoteAtomic"));
        uint256 rawProperty=10**json.readUint(".package.asset.decimals");
        uint160 sqrtPrice=uint160(Math.sqrt(propertyFirst()?Math.mulDiv(price,1<<192,rawProperty):Math.mulDiv(rawProperty,1<<192,price)));
        initialTick=TickMath.getTickAtSqrtPrice(sqrtPrice)/60*60;
        uint64 observed=uint64(json.readUint(".package.initialAppraisal.observedAt"));
        // Replay the dated synthetic dossier; no claim that its appraisal is current on a live chain.
        vm.warp(uint256(observed)+7200);
        (engine,hook)=install(Install(address(this),address(this),address(property),address(checker),address(factory),address(adapter),
            deployCode("MintwareMarketLifecycleModule.sol:MintwareMarketLifecycleModule"),initialTick,observed,json.readBytes32(".package.initialAppraisal.reportHash")));
        (Currency c0,Currency c1,uint24 fee,int24 spacing,IHooks hooks)=engine.poolKey();key=PoolKey(c0,c1,fee,spacing,hooks);
        idle0=MintwareIdleYieldAdapter(address(engine.adapter0())); idle1=MintwareIdleYieldAdapter(address(engine.adapter1()));
        property.setEligible(address(engine),true); property.setEligible(address(idle0),true); property.setEligible(address(idle1),true);
        checker.set(address(engine),address(property),PermissionFlags.LIQUIDITY_ALLOWED);engine.activate();
        router=new PermissionedRoutingEntrypoint(manager,factory);adapter.updateAllowedWrapper(address(router),true);adapter.updateSwappingEnabled(true);
        for(uint256 i;i<2;++i){address who=i==0?alice:bob;property.setEligible(who,true);property.mint(who,100_000e18);deal(USDC,who,1_000_000e6);
            checker.set(who,address(property),i==0?PermissionFlags.ALL_ALLOWED:PermissionFlags.SWAP_ALLOWED);
            vm.startPrank(who);property.approve(address(engine),type(uint256).max);usdc.approve(address(engine),type(uint256).max);
            property.approve(address(router),type(uint256).max);usdc.approve(address(router),type(uint256).max);vm.stopPrank();}
    }
    function _deposit(address who, uint256 prop, uint256 quote) internal {
        vm.prank(who);
        engine.deposit(propertyFirst() ? prop : quote, propertyFirst() ? quote : prop, 1);
    }
    function _seed() internal {
        _deposit(alice, 100e18, 10_000e6);
        engine.deployLiquidity(idle0.totalAssets(), idle1.totalAssets(), false, 0, 0, 0, 1);
    }
    function _plan(bool zeroForOne, uint128 amount) internal view returns (bytes memory) {
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(IV4Router.ExactInputSingleParams(key, zeroForOne, amount, 1, 0, bytes("")));
        params[1] = abi.encode(zeroForOne ? key.currency0 : key.currency1, uint256(amount));
        params[2] = abi.encode(zeroForOne ? key.currency1 : key.currency0, uint256(1));
        return abi.encode(abi.encodePacked(uint8(Actions.SWAP_EXACT_IN_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL)), params);
    }
    function _trade(address who, bool propertyIn, uint128 amount) internal {
        bytes memory plan = _plan(propertyIn == propertyFirst(), amount);
        vm.prank(who); router.execute(plan);
    }
    function _hookError(bytes4 callback, bytes memory reason) internal view returns (bytes memory) {
        return abi.encodeWithSelector(CustomRevert.WrappedError.selector, address(hook), callback, reason, abi.encodeWithSelector(Hooks.HookCallFailed.selector));
    }
    function _tick() internal view returns (int24 tick) { (, tick,,) = manager.getSlot0(key.toId()); }
    function _assertCustody(uint256 slack) internal view {
        assertEq(adapter.balanceOf(address(engine)), 0);
        assertEq(adapter.balanceOf(address(router)), 0);
        assertEq(adapter.balanceOf(address(adapter)), 0);
        assertEq(adapter.balanceOf(address(manager)), adapter.totalSupply());
        assertEq(property.balanceOf(address(manager)), 0);
        assertEq(property.balanceOf(address(adapter)), adapter.totalSupply() + slack);
        assertEq(usdc.balanceOf(address(adapter)), 0);
    }
    function _expectBandRefusal(bool propertyIn, uint128 amount) internal {
        bytes memory plan = _plan(propertyIn == propertyFirst(), amount);
        vm.prank(bob);
        (bool ok, bytes memory error) = address(router).call(abi.encodeCall(router.execute, (plan)));
        assertFalse(ok);
        assertEq(bytes4(error), CustomRevert.WrappedError.selector);
        bytes memory inner = new bytes(error.length - 4);
        for (uint256 i; i < inner.length; ++i) inner[i] = error[i + 4];
        (address failed, bytes4 callback, bytes memory reason,) = abi.decode(inner, (address, bytes4, bytes, bytes));
        assertEq(failed, address(hook)); assertEq(callback, IHooks.afterSwap.selector);
        assertEq(bytes4(reason), MintwareRwaAppraisalHook.PriceOutOfBand.selector);
    }

    function test_allowlistedSwapAndNonAllowlistedBlocked() public {
        _seed();uint256 beforeBalance=property.balanceOf(bob);_trade(bob,false,100e6);assertGt(property.balanceOf(bob),beforeBalance);
        checker.set(bob,address(property),PermissionFlags.NONE);
        bytes memory plan=_plan(!propertyFirst(),100e6);
        vm.prank(bob);vm.expectRevert(_hookError(IHooks.beforeSwap.selector,abi.encodeWithSelector(MintwareRwaAppraisalHook.Unauthorized.selector)));router.execute(plan);
    }
    function test_liquidityPermissionAndNonTransferableShares() public {
        _seed();vm.expectRevert(MintwareOwnedPoolMarketEngine.LiquidityNotAllowed.selector);_deposit(bob,0,100e6);
        vm.prank(alice);vm.expectRevert(MintwareOwnedPoolMarketEngine.SharesNonTransferable.selector);engine.transfer(bob,1);
        vm.prank(alice);engine.approve(bob,1);vm.prank(bob);vm.expectRevert(MintwareOwnedPoolMarketEngine.SharesNonTransferable.selector);engine.transferFrom(alice,bob,1);
    }
    function test_appraisalStepsAndReportBinding() public {
        vm.warp(vm.getBlockTimestamp()+1 hours);
        bytes32 report=json.readBytes32(".dossier.evidence[1].contentHash");
        assertEq(report,sha256(bytes(json.readString(".reportText"))));
        // Keeper submission gate checks published evidence; the hook authenticates the test ERC-1271 appraiser.
        vm.expectRevert("published report hash");this.postReviewed(initialTick+1,bytes32(uint256(1)));
        this.postReviewed(initialTick+500,report);assertEq(hook.appraisalTick(),initialTick+500);
        vm.warp(vm.getBlockTimestamp()+1 hours);
        vm.expectRevert(MintwareRwaAppraisalHook.StepTooLarge.selector);this.postReviewed(initialTick+1001,report);
    }
    function postReviewed(int24 tick,bytes32 report) external {
        require(msg.sender==address(this),"test only");
        require(report==json.readBytes32(".dossier.evidence[1].contentHash"),"published report hash");
        hook.postAppraisal(tick,uint64(vm.getBlockTimestamp()),report,uint64(vm.getBlockTimestamp()+packageConfig().maxAppraisalAge),vm.getBlockTimestamp(),"");
    }
    function test_wrongSideOutsideSpecBandReverts() public { _seed();int24 beforeTick=_tick();_expectBandRefusal(true,100_000e18);assertEq(_tick(),beforeTick); }
    function test_staleBlocksRiskButGraceExitWorks() public {
        _seed();vm.warp(uint256(hook.observedAt())+packageConfig().maxAppraisalAge+1);
        assertFalse(hook.isFresh());assertTrue(hook.oracleReady());
        vm.expectRevert(MintwareMarketEngineCore.ExitMarkUnavailable.selector);_deposit(alice,0,100e6);
        bytes memory plan=_plan(!propertyFirst(),100e6);vm.prank(bob);
        vm.expectRevert(_hookError(IHooks.beforeSwap.selector,abi.encodeWithSelector(MintwareRwaAppraisalHook.AppraisalStale.selector)));router.execute(plan);
        vm.prank(address(engine));engine.readPricesForExit();
        uint256 shares=engine.balanceOf(alice);vm.prank(alice);(uint256 burned,uint256 a,uint256 b)=engine.withdraw(shares,alice,0,0);
        assertEq(burned,shares);assertGt(a,0);assertGt(b,0);
    }
    function test_installedPackageAndPrice() public view {
        assertEq(hook.maxExitMarkAge(),packageConfig().maxAppraisalAge+packageConfig().oracleGraceSecs);
        (uint256 price,uint64 observed)=hook.latestMark();assertApproxEqRel(price,vm.parseUint(json.readString(".package.initialAppraisal.priceQuoteAtomic"))*1e12,0.0061e18);
        assertEq(observed,json.readUint(".package.initialAppraisal.observedAt"));assertEq(factory.verifiedPermissionsAdapterOf(address(adapter)),address(property));
    }
}
