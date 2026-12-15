// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;
import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {MintwareRwaWrapper} from "../../src/rwa/MintwareRwaWrapper.sol";

/// TESTNET ONLY. Mirrors the custody/control selectors of WrapperIssuerFixture,
/// without its permissionless mutation, tax or callback fault-injection methods.
contract TestRwaIssuerToken is ERC20 {
    address public immutable issuer;
    bool public paused;
    mapping(address => bool) public frozen;
    mapping(address => bool) public eligible;
    constructor(address owner) ERC20("Mintware Test Issuer Token (testnet, no value)", "X_TEST") {
        require(block.chainid == 84532 || block.chainid == 31337, "testnet only");
        issuer = owner;
    }
    modifier onlyIssuer() { require(msg.sender == issuer, "issuer only"); _; }
    function decimals() public pure override returns (uint8) { return 6; }
    function pauseStatus() external view returns (bool) { return paused; }
    function isRebasing() external pure returns (bool) { return false; }
    function setPaused(bool value) external onlyIssuer { paused = value; }
    function setFrozen(address who, bool value) external onlyIssuer { frozen[who] = value; }
    function setEligible(address who, bool value) external onlyIssuer { eligible[who] = value; }
    function issue(address who, uint256 amount) external onlyIssuer { _mint(who, amount); }
    function _update(address from, address to, uint256 amount) internal override {
        require(!paused && !frozen[from] && !frozen[to], "issuer control");
        require((from == address(0) || eligible[from]) && (to == address(0) || eligible[to]), "custody list");
        super._update(from, to, amount);
    }
}

contract DeployTestRwaWrapper is Script {
    address public constant DEPLOYER = 0x9c646C48a302f4725450669f1218d3FDb3e933AD;
    function run() external returns (TestRwaIssuerToken token, MintwareRwaWrapper wrapper) {
        require(block.chainid == 84532 || block.chainid == 31337, "testnet only");
        address holder = vm.envOr("TEST_WRAPPER_HOLDER", DEPLOYER);
        require(holder != address(0), "holder required");
        if (vm.envOr("TEST_WRAPPER_BROADCAST", false)) {
            uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");
            require(vm.addr(key) == DEPLOYER, "wrong deployer");
            vm.startBroadcast(key);
        } else vm.startBroadcast(DEPLOYER);
        token = new TestRwaIssuerToken(DEPLOYER);
        wrapper = new MintwareRwaWrapper(address(token), DEPLOYER, token.pauseStatus.selector,
            token.frozen.selector, true,
            MintwareRwaWrapper.Admission(true, DEPLOYER, token.eligible.selector, bytes4(0), token.isRebasing.selector),
            MintwareRwaWrapper.RedemptionMode.Async);
        token.setEligible(address(wrapper), true);
        token.setEligible(holder, true);
        wrapper.proposeAddition(holder);
        vm.stopBroadcast();
        console2.log("TESTNET ONLY / NO VALUE; issuer and feeSink", DEPLOYER);
        console2.log("Mock issuer token", address(token));
        console2.log("Async wrapper", address(wrapper));
        console2.log("Test holder (admission pending 48 hours)", holder);
        console2.log("Holder admission ETA", wrapper.pendingAdditionEta(holder));
    }
}
