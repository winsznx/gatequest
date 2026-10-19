// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Deployless probe for scan-catalog.mjs. It is never deployed: the scanner sends its
/// creation code (plus constructor arguments) as an `eth_call` with no `to`. The constructor
/// STATICCALLs `netlist(uint256)` on each processor contract and returns
/// `abi.encode(uint256[] lengths)` as its "runtime code", so the scanner learns every netlist's
/// byte length without downloading the bodies. A reverted or malformed call reports
/// `type(uint256).max`.
///
/// Rebuild the BYTECODE constant in scan-catalog.mjs with:
///   solc --optimize --evm-version paris --bin NetlistLengths.sol
contract NetlistLengths {
    constructor(address[] memory cpus, uint256[] memory ids) {
        uint256 n = cpus.length;
        require(ids.length == n, "length mismatch");
        uint256[] memory lengths = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            address cpu = cpus[i];
            uint256 id = ids[i];
            uint256 len = type(uint256).max;
            assembly ("memory-safe") {
                let p := mload(0x40)
                mstore(p, shl(224, 0x3fc4be56)) // netlist(uint256)
                mstore(add(p, 4), id)
                if staticcall(gas(), cpu, p, 36, 0, 0) {
                    if gt(returndatasize(), 63) {
                        returndatacopy(p, 0, 64)
                        let l := mload(add(p, 32))
                        // Standard encoding only: head offset 0x20 and a body that fits the returndata.
                        if and(eq(mload(p), 0x20), iszero(lt(sub(returndatasize(), 64), l))) { len := l }
                    }
                }
            }
            lengths[i] = len;
        }
        bytes memory out = abi.encode(lengths);
        assembly ("memory-safe") {
            return(add(out, 32), mload(out))
        }
    }
}
