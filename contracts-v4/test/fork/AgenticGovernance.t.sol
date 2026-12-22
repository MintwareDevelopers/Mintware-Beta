// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {MarketEngineFixture} from "../market-engine/MarketEngineCore.t.sol";
import {GovernanceHandover, T29Safe} from "../../script/agentic/GovernanceHandover.s.sol";
import {MintwareMarketLifecycleModule as Module} from "../../src/vaults/MintwareMarketLifecycleModule.sol";
import {MintwareMultiVenueYieldAdapter} from "../../src/vaults/MintwareMultiVenueYieldAdapter.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";
import {MintwarePaymentGateway} from "../../src/payments/MintwarePaymentGateway.sol";

/// Real canonical Safe on Base Sepolia fork; synthetic market/token/adapter fixtures explicitly retained.
contract AgenticGovernanceTest is MarketEngineFixture {
    GovernanceHandover helper;
    address safe;
    address treasury;
    address keeper = address(0x2904);
    address guardian = address(0x2905);
    Module k;
    function setUp() public override {
        string memory url = vm.envOr("T29_LOCAL_FORK_URL", string(""));
        if (bytes(url).length == 0) { vm.skip(true); return; }
        require(_local(url), "owned loopback fork only");
        vm.createSelectFork(url);
        require(block.chainid == 31337, "local chain only");
        super.setUp();
        helper = new GovernanceHandover();
        safe = helper.deploySafe(2911); treasury = helper.deploySafe(2912);
        k = Module(address(engine));
        helper.handover(address(engine),safe,true);
        helper.handoverPolicy(address(marketPolicy),safe);
        assertEq(marketPolicy.pendingOwner(),address(0));
        _call(address(engine),abi.encodeWithSignature("setGuardian(address)",guardian));
        _call(address(engine),abi.encodeCall(Module.keeperConfigure,(0,uint160(keeper),0)));
        _call(address(marketPolicy),abi.encodeWithSignature("configure(address,uint8,uint256,uint8)",address(engine),uint8(1),uint160(treasury),uint8(0)));
        vm.warp(block.timestamp+48 hours);
        _call(address(engine),abi.encodeCall(Module.keeperConfigure,(0,0,1)));
        _call(address(marketPolicy),abi.encodeWithSignature("configure(address,uint8,uint256,uint8)",address(engine),uint8(1),0,uint8(1)));
        mark.set(1e18,uint64(block.timestamp));
        _deposit(alice,100e18,100e18);
        assertEq(engine.owner(),safe); assertEq(marketPolicy.owner(),safe);
        assertEq(k.keeper(),keeper); assertEq(engine.guardian(),guardian);
        (,address recipient)=marketPolicy.feeTerms(address(engine)); assertEq(recipient,treasury);
    }
    function _local(string memory url) private pure returns(bool) {
        bytes memory s=bytes(url); bytes memory prefix=bytes("http://127.0.0.1:");
        if(s.length<=prefix.length) return false;
        for(uint256 i;i<prefix.length;i++) if(s[i]!=prefix[i]) return false;
        for(uint256 i=prefix.length;i<s.length;i++) if(s[i]<0x30 || s[i]>0x39) return false;
        return true;
    }
    function _call(address target,bytes memory data) internal { helper.safeCall(safe,target,data); }
    function test_keeperCompromise_instantRemoval_thenDelayedReplacement() public {
        vm.prank(guardian); engine.pause(); assertTrue(engine.paused());
        _call(address(engine),abi.encodeCall(Module.keeperConfigure,(0,0,0)));
        assertEq(k.keeper(),address(0));
        address next=address(0x2906);
        _call(address(engine),abi.encodeCall(Module.keeperConfigure,(0,uint160(next),0)));
        (,uint256[6] memory pending,uint256[6] memory eta,,)=k.keeperState();
        assertEq(pending[0],uint160(next)); assertEq(eta[0],block.timestamp+48 hours);
        vm.expectRevert(); _call(address(engine),abi.encodeCall(Module.keeperConfigure,(0,0,1)));
        vm.prank(keeper); vm.expectRevert(); k.keeperAllocateIdle(1,0,bytes32(0),bytes32(0));
        vm.warp(eta[0]); assertEq(k.keeper(),address(0)); // ETA alone is not confirmation.
        _call(address(engine),abi.encodeCall(Module.keeperConfigure,(0,0,1)));
        assertEq(k.keeper(),next);
    }
    function test_guardianRotation_isImmediate_noContractTimelock() public {
        address next=address(0x2907); uint256 timestamp=block.timestamp;
        _call(address(engine),abi.encodeWithSignature("setGuardian(address)",next));
        assertEq(block.timestamp,timestamp); assertEq(engine.guardian(),next);
        vm.prank(guardian); vm.expectRevert(); engine.pause();
        vm.prank(next); engine.pause(); assertTrue(engine.paused());
        _call(address(engine),abi.encodeWithSignature("unpause()")); assertFalse(engine.paused());
    }
    function test_feeRecipient_pending_exitBeforeAtAndAfterETA() public {
        address next=helper.deploySafe(2913);
        _call(address(marketPolicy),abi.encodeWithSignature("configure(address,uint8,uint256,uint8)",address(engine),uint8(1),uint160(next),uint8(0)));
        (uint256 current,uint256 pending,uint256 eta)=marketPolicy.settings(address(engine),1);
        assertEq(current,uint160(treasury)); assertEq(pending,uint160(next));
        vm.expectRevert(); _call(address(marketPolicy),abi.encodeWithSignature("configure(address,uint8,uint256,uint8)",address(engine),uint8(1),0,uint8(1)));
        vm.prank(alice); (uint256 burned,,)=engine.withdraw(50e18,alice,0,0); assertEq(burned,50e18);
        vm.warp(eta); (,address recipient)=marketPolicy.feeTerms(address(engine)); assertEq(recipient,treasury);
        vm.prank(alice); (burned,,)=engine.withdraw(50e18,alice,0,0); assertEq(burned,50e18);
        _call(address(marketPolicy),abi.encodeWithSignature("configure(address,uint8,uint256,uint8)",address(engine),uint8(1),0,uint8(1)));
        (,recipient)=marketPolicy.feeTerms(address(engine)); assertEq(recipient,next);
        vm.prank(alice); (burned,,)=engine.withdraw(100e18,alice,0,0); assertEq(burned,100e18);
    }
    function test_lostOwner_twoSignatures_andRoleSpecificHandovers() public {
        vm.expectRevert(); engine.setGuardian(address(this));
        vm.expectRevert(); marketPolicy.configure(address(engine),0,0,0);
        _call(address(engine),abi.encodeWithSignature("setMaxPauseDuration(uint256)",uint256(1 days)));
        assertEq(engine.maxPauseDuration(),1 days);
        // Actual two-step adapter ownership, no impersonation of the Safe.
        MintwareMultiVenueYieldAdapter router=new MintwareMultiVenueYieldAdapter(address(token0),address(engine),address(this));
        helper.handover(address(router),safe,true);
        _call(address(router),abi.encodeCall(router.setKeeper,(keeper))); assertEq(router.keeper(),keeper);
        // Wrapper issuer rotation is delayed; immutable fee sink must be correct at creation.
        MintwareRwaWrapper w=new MintwareRwaWrapper(address(token0),address(this),bytes4(0),bytes4(0),false,
            MintwareRwaWrapper.Admission(true,treasury,bytes4(0),bytes4(0),bytes4(0)), MintwareRwaWrapper.RedemptionMode.Sync);
        w.proposeIssuer(safe); vm.expectRevert(); _call(address(w),abi.encodeCall(w.acceptIssuer,()));
        vm.warp(block.timestamp+48 hours); _call(address(w),abi.encodeCall(w.acceptIssuer,()));
        assertEq(w.issuer(),safe); assertEq(w.feeSink(),treasury);
        vm.expectRevert(); w.proposeAddition(alice);
        _call(address(w),abi.encodeCall(w.proposeAddition,(alice)));
        // Gateway AccessControl: grant and verify BEFORE revoking former administrator.
        MintwarePaymentGateway gateway=new MintwarePaymentGateway(address(engine),address(this));
        gateway.grantRole(bytes32(0),safe); assertTrue(gateway.hasRole(bytes32(0),safe));
        _call(address(gateway),abi.encodeWithSignature("grantRole(bytes32,address)",gateway.RELAYER_ROLE(),keeper));
        _call(address(gateway),abi.encodeWithSignature("grantRole(bytes32,address)",gateway.PAUSER_ROLE(),guardian));
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        _call(address(gateway),abi.encodeCall(gateway.applyRoleGrant,(gateway.RELAYER_ROLE(),keeper)));
        _call(address(gateway),abi.encodeCall(gateway.applyRoleGrant,(gateway.PAUSER_ROLE(),guardian)));
        _call(address(gateway),abi.encodeWithSignature("revokeRole(bytes32,address)",gateway.RELAYER_ROLE(),address(this)));
        _call(address(gateway),abi.encodeWithSignature("revokeRole(bytes32,address)",gateway.PAUSER_ROLE(),address(this)));
        _call(address(gateway),abi.encodeWithSignature("revokeRole(bytes32,address)",bytes32(0),address(this)));
        assertFalse(gateway.hasRole(bytes32(0),address(this)));
        vm.prank(guardian); gateway.pause(); assertTrue(gateway.paused());
        assertEq(T29Safe(safe).getThreshold(),2);
    }
}
