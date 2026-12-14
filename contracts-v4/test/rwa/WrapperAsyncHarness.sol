// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";

contract AsyncHarnessToken is ERC20 {
    constructor() ERC20("Fixture", "FIX") {}
    function issue(address to, uint256 amount) external { _mint(to, amount); }
    function seize(address from, uint256 amount) external { _burn(from, amount); }
}
contract AsyncHarnessController {
    constructor(MintwareRwaWrapper w) { w.setOperator(msg.sender, true); }
}
/// Shared Forge/Echidna state machine. Loss is bounded to unreserved backing here;
/// seizure of reserved backing and restoration have a separate unit regression.
contract WrapperAsyncHarness {
    AsyncHarnessToken public token;
    MintwareRwaWrapper public w;
    address public other;
    uint256 public deposited;
    uint256 public donated;
    uint256 public lost;
    uint256 public paid;
    uint256 public fulfilled;
    uint256 public burned;
    uint256 public recovered;
    uint256 public requests;
    uint256 public claims;
    constructor() {
        token = new AsyncHarnessToken();
        w = new MintwareRwaWrapper(address(token), address(this), 0, 0, false,
            MintwareRwaWrapper.Admission(true, address(this), 0, 0, 0), MintwareRwaWrapper.RedemptionMode.Async);
        other = address(new AsyncHarnessController(w));
        w.proposeAddition(address(this)); token.approve(address(w), type(uint256).max);
    }
    function mint(uint96 raw) public {
        if (!w.approved(address(this))) {
            if (block.timestamp < w.pendingAdditionEta(address(this))) return;
            w.confirmAddition(address(this));
        }
        if (w.totalBacking() < w.claimableReserve() + w.unfulfilledSupply()) return;
        uint256 amount = uint256(raw) % 1e24 + 1;
        token.issue(address(this), amount); w.deposit(amount, address(this)); deposited += amount;
    }
    function request(uint96 raw, bool second) public {
        uint256 balance = w.balanceOf(address(this)); if (balance == 0) return;
        uint256 amount = uint256(raw) % balance + 1;
        w.requestRedeem(amount, second ? other : address(this), address(this)); requests++;
    }
    function fulfill(uint96 raw, bool second) public {
        address c = second ? other : address(this); uint256 pending = w.pendingRedeemRequest(0, c);
        if (pending == 0) return;
        uint256 amount = uint256(raw) % pending + 1; uint256 assets = w.convertToAssets(amount);
        w.fulfillRedeem(c, amount, assets); fulfilled += assets;
    }
    function claim(uint96 raw, bool second, bool byAssets) public {
        address c = second ? other : address(this); uint256 shares = w.claimableRedeemRequest(0, c);
        if (shares == 0) return;
        uint256 assets;
        if (byAssets && w.claimableRedeemAssets(c) > 0) {
            assets = uint256(raw) % w.claimableRedeemAssets(c) + 1;
            shares = w.withdraw(assets, address(this), c);
        } else {
            shares = uint256(raw) % shares + 1;
            assets = w.redeem(shares, address(this), c);
        }
        burned += shares; paid += assets; claims++;
    }
    function cancel(uint96 raw, bool second) public {
        address c = second ? other : address(this); uint256 pending = w.pendingRedeemRequest(0, c);
        if (pending == 0) return;
        w.cancelRedeem(uint256(raw) % pending + 1, c);
    }
    function seize(uint96 raw) public {
        uint256 amount = uint256(raw) % (w.backingAvailable() + 1);
        token.seize(address(w), amount); lost += amount;
    }
    function donate(uint96 raw) public {
        uint256 amount = uint256(raw) % 1e24; token.issue(address(w), amount); donated += amount;
    }
    function recover() public { recovered += w.recover(); }
    function property_conservation() public view returns (bool) {
        return w.totalSupply() == deposited + recovered - burned &&
            w.totalBacking() == deposited + donated - lost - paid &&
            w.circulatingSupply() + w.totalPendingShares() + w.totalClaimableShares() == w.totalSupply();
    }
    function property_queues() public view returns (bool) {
        return w.totalPendingShares() == w.pendingRedeemRequest(0, address(this)) + w.pendingRedeemRequest(0, other) &&
            w.totalClaimableShares() == w.claimableRedeemRequest(0, address(this)) + w.claimableRedeemRequest(0, other) &&
            w.claimableReserve() == w.claimableRedeemAssets(address(this)) + w.claimableRedeemAssets(other) &&
            w.balanceOf(address(w)) == w.totalPendingShares() + w.totalClaimableShares();
    }
    function property_reserves() public view returns (bool) {
        return paid + w.claimableReserve() <= fulfilled && w.totalBacking() >= w.claimableReserve() &&
            (w.totalClaimableShares() != 0 || w.claimableReserve() == 0);
    }
    function property_backing() public view returns (bool) {
        // External loss qualifies the literal 1:1 invariant; conversions never promise unavailable backing.
        return w.convertToAssets(w.unfulfilledSupply()) <= w.backingAvailable() &&
            (lost != 0 || w.circulatingSupply() + w.totalPendingShares() <= w.backingAvailable());
    }
}
