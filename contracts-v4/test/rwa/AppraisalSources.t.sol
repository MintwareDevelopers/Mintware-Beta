// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {OwnedPoolEngineFixture} from "./OwnedPoolEngine.t.sol";
import {MintwareRwaAppraisalHook as Hook} from "../../src/rwa/MintwareRwaAppraisalHook.sol";
import {MWBoundedMarkRead} from "../../src/lib/MWBoundedMarkRead.sol";
import {IMarketAssetMark} from "../../src/vaults/IMarketAssetMark.sol";
import {ChainlinkUsdRatioMarketMark} from "../../src/vaults/ChainlinkUsdRatioMarketMark.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

contract AppraisalWallet is IERC1271 {
    address immutable signer;
    bool public revoked;
    constructor(address signer_) { signer = signer_; }
    function revoke() external { revoked = true; }
    function isValidSignature(bytes32 digest, bytes memory signature) external view returns (bytes4) {
        return !revoked && ECDSA.recover(digest, signature) == signer ? IERC1271.isValidSignature.selector : bytes4(0);
    }
}
contract AppraisalFeed is IMarketAssetMark {
    address public immutable asset;
    address public immutable quoteAsset;
    uint256 public price;
    uint64 public at;
    constructor(address a, address q) { asset=a; quoteAsset=q; }
    function set(uint256 p, uint64 t) external { price=p; at=t; }
    function latestMark() external view returns (uint256, uint64) { return (price, at); }
}
contract AppraisalAggregator {
    uint8 public constant decimals = 18;
    int256 public answer;
    uint256 public at;
    uint256 public started;
    function set(int256 a, uint256 t, uint256 s) external { answer=a; at=t; started=s; }
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, started, at, 1);
    }
}

abstract contract AppraisalSourceBehavior is OwnedPoolEngineFixture {
    uint256 constant SIGNER = 0xA11CE;
    bytes32 constant REPORT = keccak256("appraiser report");
    function _rotate(Hook.PriceSource source, address provider) internal {
        hook.proposePriceSource(source,provider);
        vm.warp(vm.getBlockTimestamp()+48 hours);
        hook.applyPriceSource();
    }
    function _sig(Hook h, int24 tick, uint64 at, uint64 expiry, uint256 nonce, uint256 signer) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signer,h.appraisalDigest(tick,at,REPORT,expiry,nonce));
        return abi.encodePacked(r,s,v);
    }
    function _post(int24 tick, uint256 nonce, uint256 signer) internal {
        uint64 at=uint64(vm.getBlockTimestamp()); uint64 expiry=at+30 days;
        bytes memory signature=_sig(hook,tick,at,expiry,nonce,signer);
        hook.postAppraisal(tick,at,REPORT,expiry,nonce,signature);
    }
    function _feed() internal returns (AppraisalFeed f) {
        f=new AppraisalFeed(address(property),address(usdc));
        f.set(_price(initialTick),uint64(vm.getBlockTimestamp()));
        _rotate(Hook.PriceSource.Oracle,address(f));
    }
    // Select the interior of a tick interval, avoiding integer-boundary ambiguity in either orientation.
    function _price(int24 tick) internal view returns (uint256) {
        return (hook.priceAtTick(tick)+hook.priceAtTick(tick+1))/2;
    }
    function _refresh(AppraisalFeed f,int24 tick) internal {
        f.set(_price(tick),uint64(vm.getBlockTimestamp())); hook.refreshOracle();
    }
    function test_unavailable_oracle_payload_keeps_complete_exit_bounded() public {
        _seed();
        AppraisalFeed f = _feed();
        _refresh(f, initialTick);
        assertTrue(hook.isFresh());
        bytes memory payload = new bytes(65_536);
        vm.mockCall(address(f), abi.encodeCall(f.latestMark, ()), payload);
        assertFalse(hook.isFresh{gas: 300_000}());
        assertFalse(hook.oracleReady{gas: 300_000}());
        uint256 shares = engine.balanceOf(alice);
        vm.prank(alice);
        (uint256 burned,,) = engine.withdraw{gas: 1_500_000}(shares, alice, 0, 0);
        assertEq(burned, shares);
        assertEq(engine.balanceOf(alice), 0);
        vm.clearMockedCalls();
        vm.mockCallRevert(address(f), abi.encodeCall(f.latestMark, ()), payload);
        assertFalse(hook.isFresh{gas: 300_000}());
        assertFalse(hook.oracleReady{gas: 300_000}());
    }

    function test_signedEOAHappyPathAndReplayRefusal() public {
        _rotate(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        _post(initialTick+10,11,SIGNER);
        (uint256 price,uint64 at)=hook.latestMark();
        assertEq(price,hook.priceAtTick(initialTick+10)); assertEq(at,vm.getBlockTimestamp());
        assertTrue(hook.usedNonces(hook.sourceEpoch(),11));
        vm.warp(vm.getBlockTimestamp()+1 hours);
        bytes memory sig=_sig(hook,initialTick+20,uint64(vm.getBlockTimestamp()),uint64(vm.getBlockTimestamp()+30 days),11,SIGNER);
        vm.expectRevert(Hook.NonceUsed.selector);
        hook.postAppraisal(initialTick+20,uint64(vm.getBlockTimestamp()),REPORT,uint64(vm.getBlockTimestamp()+30 days),11,sig);
    }
    function test_wrongSignerAndPayloadMutationRefused() public {
        _rotate(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        uint64 at=uint64(vm.getBlockTimestamp());
        bytes memory sig=_sig(hook,initialTick,at,at+30 days,1,0xB0B);
        vm.expectRevert(Hook.InvalidSignature.selector); hook.postAppraisal(initialTick,at,REPORT,at+30 days,1,sig);
        sig=_sig(hook,initialTick,at,at+30 days,1,SIGNER);
        vm.expectRevert(Hook.InvalidSignature.selector); hook.postAppraisal(initialTick+1,at,REPORT,at+30 days,1,sig);
        vm.expectRevert(Hook.InvalidSignature.selector); hook.postAppraisal(initialTick,at,keccak256("other report"),at+30 days,1,sig);
        assertTrue(hook.isFresh()); // Invalid submissions leave the retained observation intact.
    }
    function test_chainAndHookDomainBinding() public {
        _rotate(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        uint64 at=uint64(vm.getBlockTimestamp());
        bytes memory sig=_sig(hook,initialTick,at,at+30 days,1,SIGNER);
        vm.chainId(block.chainid+1);
        vm.expectRevert(Hook.InvalidSignature.selector); hook.postAppraisal(initialTick,at,REPORT,at+30 days,1,sig);
        Hook other=_deployHook(); PoolKey memory k=key; k.hooks=IHooks(other);
        other.pinPoolKey(k,factory,address(usdc));
        other.proposePriceSource(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        vm.warp(vm.getBlockTimestamp()+48 hours); other.applyPriceSource();
        at=uint64(vm.getBlockTimestamp()); sig=_sig(hook,initialTick,at,at+30 days,1,SIGNER);
        vm.expectRevert(Hook.InvalidSignature.selector); other.initAppraisal(initialTick,at,REPORT,at+30 days,1,sig);
    }
    function test_expiredStaleFutureAndExcessValidityRefused() public {
        _rotate(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        uint64 at=uint64(vm.getBlockTimestamp());
        bytes memory sig=_sig(hook,initialTick,at-1,at-1,1,SIGNER);
        vm.expectRevert(Hook.InvalidObservation.selector); hook.postAppraisal(initialTick,at-1,REPORT,at-1,1,sig);
        vm.expectRevert(Hook.InvalidObservation.selector); hook.postAppraisal(initialTick,at+1,REPORT,at+30 days,1,"");
        vm.expectRevert(Hook.InvalidObservation.selector); hook.postAppraisal(initialTick,at,REPORT,at+30 days+1,1,"");
        vm.warp(vm.getBlockTimestamp()+31 days);
        vm.expectRevert(Hook.InvalidObservation.selector); hook.postAppraisal(initialTick,at,REPORT,at+30 days,1,"");
    }
    function test_shortValidityGatesRiskAndGraceButNeverCompleteExit() public {
        _seed(); _rotate(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        uint64 at=uint64(vm.getBlockTimestamp()); bytes memory sig=_sig(hook,initialTick,at,at+1 hours,1,SIGNER);
        hook.postAppraisal(initialTick,at,REPORT,at+1 hours,1,sig);
        vm.warp(at+1 hours); assertTrue(hook.isFresh());
        vm.warp(at+1 hours+1); assertFalse(hook.isFresh()); assertTrue(hook.oracleReady());
        vm.warp(at+1 hours+7 days+1); assertFalse(hook.oracleReady());
        vm.expectRevert(Hook.AppraisalStale.selector); hook.latestMark();
        hook.pauseTrading(); engine.harvest();
        uint256 shares=engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0); assertEq(burned,shares);
    }
    function test_ERC1271AppraiserAndRevocation() public {
        AppraisalWallet wallet=new AppraisalWallet(vm.addr(SIGNER));
        _rotate(Hook.PriceSource.SignedAppraisal,address(wallet)); _post(initialTick,1,SIGNER);
        assertTrue(hook.isFresh()); wallet.revoke(); vm.warp(vm.getBlockTimestamp()+1 hours);
        bytes memory sig=_sig(hook,initialTick,uint64(vm.getBlockTimestamp()),uint64(vm.getBlockTimestamp()+30 days),2,SIGNER);
        vm.expectRevert(Hook.InvalidSignature.selector);
        hook.postAppraisal(initialTick,uint64(vm.getBlockTimestamp()),REPORT,uint64(vm.getBlockTimestamp()+30 days),2,sig);
    }
    function test_timelockCancelRotationAndOldEpochSignature() public {
        _rotate(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        _post(initialTick,1,SIGNER);
        hook.proposePriceSource(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        vm.expectRevert(Hook.TimelockActive.selector); hook.applyPriceSource();
        vm.prank(bob); vm.expectRevert(); hook.cancelPriceSource();
        hook.cancelPriceSource(); vm.warp(vm.getBlockTimestamp()+48 hours);
        vm.expectRevert(Hook.NothingPending.selector); hook.applyPriceSource();
        hook.proposePriceSource(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        vm.warp(vm.getBlockTimestamp()+48 hours);
        uint64 at=uint64(vm.getBlockTimestamp()); bytes memory sig=_sig(hook,initialTick,at,at+30 days,2,SIGNER);
        hook.applyPriceSource(); assertTrue(hook.isFresh()); assertTrue(hook.oracleReady());
        vm.expectRevert(Hook.InvalidSignature.selector); hook.postAppraisal(initialTick,at,REPORT,at+30 days,2,sig);
        _post(initialTick,1,SIGNER); // Nonce namespace belongs to the new source generation.
        vm.expectRevert(Hook.AlreadySet.selector); hook.setPriceSource(Hook.PriceSource.SignedAppraisal,bob);
    }
    function test_oracleHappyPathAndSourceBinding() public {
        AppraisalFeed bad=new AppraisalFeed(address(usdc),address(property));
        vm.expectRevert(Hook.WrongSource.selector); hook.proposePriceSource(Hook.PriceSource.Oracle,address(bad));
        AppraisalFeed f=_feed(); _refresh(f,initialTick+10);
        assertEq(hook.appraisalTick(),initialTick+10);
        (uint256 price,uint64 at)=hook.latestMark(); assertEq(price,_price(initialTick+10)); assertEq(at,vm.getBlockTimestamp());
        vm.expectRevert(Hook.WrongSource.selector); hook.postAppraisal(initialTick,uint64(vm.getBlockTimestamp()),REPORT,uint64(vm.getBlockTimestamp()+30 days),1,"");
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
        vm.warp(vm.getBlockTimestamp()+1 hours);
        f.set(0,uint64(vm.getBlockTimestamp())); assertFalse(hook.isFresh());
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle();
    }
    function test_oracleStaleSequencerDownRecoveryAndExitIsolation() public {
        _seed();
        AppraisalAggregator assetFeed=new AppraisalAggregator(); AppraisalAggregator quoteFeed=new AppraisalAggregator();
        AppraisalAggregator sequencer=new AppraisalAggregator();
        ChainlinkUsdRatioMarketMark mark=new ChainlinkUsdRatioMarketMark(address(property),address(usdc),address(assetFeed),address(quoteFeed),address(sequencer),3600);
        hook.proposePriceSource(Hook.PriceSource.Oracle,address(mark));
        vm.warp(vm.getBlockTimestamp()+48 hours);
        uint64 at=uint64(vm.getBlockTimestamp());
        assetFeed.set(int256(_price(initialTick)),at,at); quoteFeed.set(1e18,at,at); sequencer.set(0,at,at-3601);
        hook.applyPriceSource();
        hook.refreshOracle(); assertTrue(hook.isFresh());
        sequencer.set(1,at,at); assertFalse(hook.isFresh()); assertFalse(hook.oracleReady());
        vm.expectRevert(MWBoundedMarkRead.MarkUnavailable.selector); hook.refreshOracle();
        vm.expectRevert(Hook.AppraisalStale.selector); hook.latestMark();
        engine.harvest(); uint256 shares=engine.balanceOf(alice);
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(shares,alice,0,0); assertEq(burned,shares);
        sequencer.set(0,at,at);
        vm.expectRevert(MWBoundedMarkRead.MarkUnavailable.selector); hook.refreshOracle();
        vm.warp(at+31 days);
        sequencer.set(0,at,at-3601);
        assertFalse(hook.isFresh()); assertTrue(hook.oracleReady());
        assetFeed.set(int256(_price(initialTick)),vm.getBlockTimestamp(),at);
        vm.expectRevert(Hook.InvalidObservation.selector); hook.refreshOracle(); // stale quote feed
        quoteFeed.set(1e18,vm.getBlockTimestamp(),at); hook.refreshOracle(); assertTrue(hook.isFresh());
    }
    function test_sourceSwitchRetainsStepCadenceAndRecentDrift() public {
        AppraisalFeed f=new AppraisalFeed(address(property),address(usdc));
        hook.proposePriceSource(Hook.PriceSource.Oracle,address(f));
        vm.warp(vm.getBlockTimestamp()+47 hours);
        hook.postAppraisal(initialTick+1000,uint64(vm.getBlockTimestamp()),REPORT,uint64(vm.getBlockTimestamp()+30 days),1,"");
        vm.warp(vm.getBlockTimestamp()+1 hours);
        hook.postAppraisal(initialTick,uint64(vm.getBlockTimestamp()),REPORT,uint64(vm.getBlockTimestamp()+30 days),2,"");
        f.set(_price(initialTick),uint64(vm.getBlockTimestamp()));
        hook.applyPriceSource(); f.set(_price(initialTick+1),uint64(vm.getBlockTimestamp()+1));
        vm.warp(vm.getBlockTimestamp()+1);
        vm.expectRevert(Hook.UpdateTooSoon.selector); hook.refreshOracle();
        vm.warp(vm.getBlockTimestamp()+1 hours);
        vm.expectRevert(Hook.DailyDriftExceeded.selector); hook.refreshOracle();
        f.set(_price(initialTick+1001),uint64(vm.getBlockTimestamp()));
        vm.expectRevert(Hook.DailyDriftExceeded.selector); hook.refreshOracle();
    }
    function test_firstSignedObservationAndNoUnsignedFallback() public {
        Hook other=_deployHook(); PoolKey memory k=key; k.hooks=IHooks(other);
        other.pinPoolKey(k,factory,address(usdc));
        other.proposePriceSource(Hook.PriceSource.SignedAppraisal,vm.addr(SIGNER));
        vm.expectRevert(Hook.TimelockActive.selector); other.applyPriceSource();
        vm.warp(vm.getBlockTimestamp()+48 hours); other.applyPriceSource();
        uint64 at=uint64(vm.getBlockTimestamp());
        bytes memory sig=_sig(other,initialTick,at,at+30 days,1,SIGNER);
        vm.expectRevert(Hook.InvalidSignature.selector); other.initAppraisal(initialTick,at,REPORT,at+30 days,1,"");
        other.initAppraisal(initialTick,at,REPORT,at+30 days,1,sig);
        manager.initialize(k,TickMath.getSqrtPriceAtTick(initialTick)); assertTrue(other.poolBound());
        (bool legacy,)=address(other).call(abi.encodeWithSignature("postAppraisal(int24,uint64,bytes32)",initialTick,at,REPORT));
        assertFalse(legacy);
    }
    function test_oracleInitialObservationAndBaseAdmission() public {
        Hook other=_deployHook(); PoolKey memory k=key; k.hooks=IHooks(other);
        other.pinPoolKey(k,factory,address(usdc));
        AppraisalFeed f=new AppraisalFeed(address(property),address(usdc));
        vm.chainId(84532);
        vm.expectRevert(Hook.WrongSource.selector); other.proposePriceSource(Hook.PriceSource.Oracle,address(f));
        vm.chainId(31337);
        other.proposePriceSource(Hook.PriceSource.Oracle,address(f));
        vm.warp(vm.getBlockTimestamp()+48 hours);
        f.set(_price(initialTick),uint64(vm.getBlockTimestamp())); other.applyPriceSource();
        vm.prank(bob); other.refreshOracle();
        manager.initialize(k,TickMath.getSqrtPriceAtTick(initialTick)); assertTrue(other.poolBound());
    }
    function testFuzz_bothSourcesMatchRollingMovementModel(uint256 seed,bool oracle) public {
        AppraisalFeed f;
        if (oracle) f=_feed();
        uint256[24] memory times; uint256[24] memory moves;
        int24 tick=initialTick;
        for(uint256 i;i<24;++i) {
            seed=uint256(keccak256(abi.encode(seed,i)));
            vm.warp(vm.getBlockTimestamp()+3600+seed%12000);
            uint256 move=(seed>>32)%1201;
            int24 next=tick+(seed%2==0 ? int24(int256(move)) : -int24(int256(move)));
            uint256 used;
            for(uint256 j;j<i;++j) if(times[j]+1 days>vm.getBlockTimestamp()) used+=moves[j];
            if(oracle) f.set(_price(next),uint64(vm.getBlockTimestamp()));
            if(oracle && move>1000) { move=1000; next=tick+(seed%2==0 ? int24(1000) : -int24(1000)); }
            if(move>1000) vm.expectRevert(Hook.StepTooLarge.selector);
            else if(used+move>2000) vm.expectRevert(Hook.DailyDriftExceeded.selector);
            if(oracle) hook.refreshOracle();
            else hook.postAppraisal(next,uint64(vm.getBlockTimestamp()),REPORT,uint64(vm.getBlockTimestamp()+30 days),i,"");
            if(move<=1000 && used+move<=2000) {tick=next;times[i]=vm.getBlockTimestamp();moves[i]=move;}
            assertEq(hook.appraisalTick(),tick);
        }
    }
}
contract AppraisalSourcesAssetFirst is AppraisalSourceBehavior {
    function propertyFirst() internal pure override returns(bool) { return true; }
}
contract AppraisalSourcesQuoteFirst is AppraisalSourceBehavior {
    function propertyFirst() internal pure override returns(bool) { return false; }
}
