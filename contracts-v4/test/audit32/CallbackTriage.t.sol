// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {MarketEngineFixture} from "../market-engine/MarketEngineCore.t.sol";
import {MintwareYieldVaultTest} from "../payments/MintwareYieldVault.t.sol";
import {MintwareMultiVenueYieldAdapterTest} from "../MintwareMultiVenueYieldAdapter.t.sol";
import {IYieldAdapter} from "../../src/vaults/IYieldAdapter.sol";

/// Callback failures are recorded, not swallowed by an assertion in an isolated child call.
contract CallbackProbe {
    address public target;
    bytes[] private attempts;
    bytes4[] private expected;
    uint256 public callbacks;
    uint256 public failures;
    bool private entered;
    function arm(address t, bytes[] memory calls, bytes4[] memory errors) external {
        target = t; attempts = calls; expected = errors; callbacks = 0; failures = 0;
    }
    function ping() external {
        if (target == address(0) || entered) return;
        entered = true;
        ++callbacks;
        for (uint256 i; i < attempts.length; ++i) {
            (bool ok, bytes memory result) = target.call(attempts[i]);
            if (ok || result.length < 4 || bytes4(result) != expected[i]) ++failures;
        }
        entered = false;
    }
}

/// ERC20 storage layout matches the fixtures' OZ ERC20. Only runtime is replaced;
/// balances/allowances remain real. Probe address is immutable, not a colliding slot.
contract CallbackToken is ERC20 {
    CallbackProbe private immutable probe;
    constructor(CallbackProbe p) ERC20("Callback", "CB") { probe = p; }
    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        probe.ping();
    }
}

contract EngineCallbackTriage is MarketEngineFixture {
    CallbackProbe p;
    function _arm() internal {
        p = new CallbackProbe();
        vm.etch(address(token0), address(new CallbackToken(p)).code);
        bytes[] memory calls = new bytes[](4);
        calls[0] = abi.encodeWithSignature("deposit(uint256,uint256,uint256)", 1, 1, 0);
        calls[1] = abi.encodeWithSignature("withdraw(uint256,address,uint256,uint256)", 1, address(p), 0, 0);
        calls[2] = abi.encodeWithSignature("harvest()");
        calls[3] = abi.encodeWithSignature("recenter(uint128)", 1);
        bytes4[] memory errors = new bytes4[](4);
        for (uint256 i; i < 4; ++i) errors[i] = bytes4(keccak256("ReentrancyGuardReentrantCall()"));
        p.arm(address(engine), calls, errors);
    }
    function _blocked() internal view { assertGt(p.callbacks(), 0, "callback must execute"); assertEq(p.failures(), 0, "nested action must hit guard"); }
    function test_triage_deposit_callback() public {
        _arm(); _deposit(alice, 100e18, 100e18); _blocked();
        assertEq(engine.totalNav(), 200e18);
        assertEq(engine.balanceOf(address(p)), 0);
    }
    function test_triage_withdraw_callback() public {
        _deposit(alice, 100e18, 100e18); _deposit(bob, 100e18, 100e18);
        uint256 shares = engine.balanceOf(alice);
        uint256 nav = engine.totalNav();
        uint256 expectedLeg = 200e18 * shares / engine.totalSupply();
        _arm();
        vm.prank(alice);
        (uint256 burned, uint256 out0, uint256 out1) = engine.withdraw(shares, alice, 0, 0);
        _blocked();
        assertEq(burned, shares); assertEq(out0, expectedLeg); assertEq(out1, expectedLeg);
        assertEq(engine.balanceOf(alice), 0); assertEq(engine.totalNav(), nav - 2 * expectedLeg);
    }
    function test_triage_adapterMove_supply_and_recall() public {
        _deposit(alice, 100e18, 100e18); engine.recallIdle(50e18, 50e18); _arm();
        engine.allocateIdle(50e18, 50e18); _blocked();
        uint256 n = p.callbacks(); engine.recallIdle(50e18, 50e18);
        assertGt(p.callbacks(), n); _blocked(); assertEq(engine.totalNav(), 200e18);
    }
    function test_triage_deploy_callback() public {
        _deposit(alice, 100e18, 100e18); _arm(); _deployBand(); _blocked();
        assertGt(engine.positionLiquidity(), 0);
    }
    function test_triage_swap_callback() public {
        _deposit(alice, 100e18, 100e18); _arm();
        (,uint256 spent,uint256 got) = engine.deployLiquidity(100e18, 100e18, true, 1e18, 1, SQRT - SQRT / 100, 1);
        _blocked(); assertGt(spent, 0); assertGt(got, 0);
    }
    function test_triage_recenter_callback() public {
        _deposit(alice, 100e18, 100e18); _deployBand(); _moveToTick(-480); _markAtSpot();
        vm.warp(block.timestamp + 1 hours); int24 old = engine.tickLower(); _arm();
        engine.recenter(1); _blocked(); assertTrue(engine.tickLower() != old);
    }
}

contract EarnCallbackTriage is MintwareYieldVaultTest {
    function test_triage_earn_withdraw_callback() public {
        _deposit(alice, 100e6); _deposit(bob, 100e6);
        CallbackProbe p = new CallbackProbe();
        vm.etch(address(token), address(new CallbackToken(p)).code);
        bytes[] memory calls = new bytes[](4);
        calls[0] = abi.encodeWithSignature("deposit(uint256,address)", 1, address(p));
        calls[1] = abi.encodeWithSignature("withdraw(uint256,address,address)", 1, address(p), alice);
        calls[2] = abi.encodeWithSignature("redeem(uint256,address,address)", 1, address(p), alice);
        calls[3] = abi.encodeWithSignature("mint(uint256,address)", 1, address(p));
        bytes4[] memory errors = new bytes4[](4);
        for (uint256 i; i < 4; ++i) errors[i] = bytes4(keccak256("ReentrancyGuardReentrantCall()"));
        p.arm(address(vault), calls, errors);
        vm.prank(alice); vault.withdraw(100e6, alice, alice);
        assertGt(p.callbacks(), 0); assertEq(p.failures(), 0);
        assertEq(vault.totalAssets(), 100e6); assertEq(vault.balanceOf(alice), 0);
    }
}

contract RouterCallbackTriage is MintwareMultiVenueYieldAdapterTest {
    function test_triage_moveChild_callback() public {
        CallbackProbe p = new CallbackProbe();
        vm.etch(address(usdc), address(new CallbackToken(p)).code);
        vm.prank(owner); router.setKeeper(address(p));
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeWithSignature("moveChild(address,uint256,bool)", address(aave), 1, false);
        calls[1] = abi.encodeWithSignature("rebalance(address[],uint16[],bytes32,bytes32)", new address[](0), new uint16[](0), bytes32(0), bytes32(0));
        bytes4[] memory errors = new bytes4[](2);
        errors[0] = bytes4(keccak256("NotSelf()"));
        errors[1] = bytes4(keccak256("ReentrancyGuardReentrantCall()"));
        p.arm(address(router), calls, errors);
        router.deposit(100e6); uint256 n = p.callbacks(); assertGt(n, 0);
        assertEq(router.withdraw(100e6), 100e6);
        assertGt(p.callbacks(), n); assertEq(p.failures(), 0); assertEq(router.totalAssets(), 0);
    }
}

/// Donates its own tokens to `target` once, from inside a token-transfer callback.
contract DonorProbe {
    address public token; address public target; uint256 public amount; bool public done; uint256 public skip;
    function arm(address tk, address t, uint256 a) external { token = tk; target = t; amount = a; done = false; skip = 0; }
    function armAfter(address tk, address t, uint256 a, uint256 n) external { token = tk; target = t; amount = a; done = false; skip = n; }
    function ping() external {
        if (done || target == address(0)) return;
        if (skip > 0) { --skip; return; }
        done = true;
        ERC20(token).transfer(target, amount);
    }
}
contract DonorToken is ERC20 {
    DonorProbe private immutable probe;
    constructor(DonorProbe p) ERC20("Donor", "DN") { probe = p; }
    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        probe.ping();
    }
}

/// Reentrancy-balance alerts ask whether value moved in during a callback is misattributed.
/// Property: a mid-call donation never reduces an existing holder's value, and the caller
/// gains at most what was donated (no amplification).
contract EngineDonationTriage is MarketEngineFixture {
    function _value(address who) internal view returns (uint256) {
        return engine.balanceOf(who) * engine.totalNav() / engine.totalSupply();
    }
    function _armDonor(uint256 d, uint256 skipTransfers) internal returns (DonorProbe p) {
        p = new DonorProbe();
        deal(address(token0), address(p), d);
        vm.etch(address(token0), address(new DonorToken(p)).code);
        p.armAfter(address(token0), address(engine), d, skipTransfers);
    }
    /// A donation inside the depositor's own transfer is refused by the exact-receipt check.
    function test_triage_deposit_donation_in_user_transfer_reverts() public {
        _deposit(bob, 100e18, 100e18);
        _armDonor(50e18, 0);
        vm.prank(alice);
        vm.expectRevert();
        engine.deposit(100e18, 100e18, 1);
        assertEq(engine.balanceOf(alice), 0);
    }
    /// A donation during the engine-to-adapter supply is refused by the adapter-receipt check.
    function test_triage_deposit_donation_in_adapter_supply_reverts() public {
        _deposit(bob, 100e18, 100e18);
        DonorProbe p = _armDonor(50e18, 1);
        vm.prank(alice);
        vm.expectRevert(bytes4(keccak256("AdapterReceiptMismatch()")));
        engine.deposit(100e18, 100e18, 1);
        assertFalse(p.done() && engine.balanceOf(alice) > 0);
    }
    function test_triage_withdraw_midcall_donation_does_not_dilute() public {
        _deposit(alice, 100e18, 100e18); _deposit(bob, 100e18, 100e18);
        uint256 shares = engine.balanceOf(alice);
        uint256 snap = vm.snapshotState();
        vm.prank(alice); engine.withdraw(shares / 2, alice, 0, 0);
        uint256 bobBase = _value(bob);
        uint256 got0Base = token0.balanceOf(alice); uint256 got1Base = token1.balanceOf(alice);
        vm.revertToState(snap);
        DonorProbe p = new DonorProbe();
        uint256 d = 50e18;
        deal(address(token0), address(p), d);
        vm.etch(address(token0), address(new DonorToken(p)).code);
        p.arm(address(token0), address(engine), d);
        vm.prank(alice); engine.withdraw(shares / 2, alice, 0, 0);
        assertTrue(p.done(), "donation must fire");
        assertGe(_value(bob) + 1, bobBase, "existing holder diluted");
        assertLe(token0.balanceOf(alice) + token1.balanceOf(alice), got0Base + got1Base + d + 1, "caller gained more than donated");
    }
}

contract EarnDonationTriage is MintwareYieldVaultTest {
    function test_triage_earn_withdraw_midcall_donation_does_not_dilute() public {
        _deposit(alice, 100e6); _deposit(bob, 100e6);
        uint256 snap = vm.snapshotState();
        vm.prank(alice); vault.withdraw(50e6, alice, alice);
        uint256 bobBase = vault.convertToAssets(vault.balanceOf(bob));
        uint256 aliceShares = vault.balanceOf(alice);
        vm.revertToState(snap);
        DonorProbe p = new DonorProbe();
        uint256 d = 30e6;
        deal(address(token), address(p), d);
        vm.etch(address(token), address(new DonorToken(p)).code);
        p.arm(address(token), address(vault), d);
        vm.prank(alice); vault.withdraw(50e6, alice, alice);
        assertTrue(p.done(), "donation must fire");
        assertGe(vault.convertToAssets(vault.balanceOf(bob)) + 1, bobBase, "existing holder diluted");
        assertGe(vault.balanceOf(alice) + 1, aliceShares - 0, "shares burned below baseline");
        assertLe(vault.balanceOf(alice), aliceShares + 1, "donation reduced burn");
    }
}
