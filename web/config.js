// Network settings. Any value can be overridden with a query parameter,
// e.g. index.html?rpc=http://127.0.0.1:26657&chainId=dev&realm=gno.land/r/tavern/liarsdice
window.LD_CONFIG = {
  rpc: "https://rpc.onyx.testnets.gno.land:443",
  chainId: "onyx-1",
  realm: "gno.land/r/g1hjjn0nfavfc669syed24yh2wwqvdqz0drqdne4/liarsdice",
  gnoweb: "https://onyx.testnets.gno.land",
  faucet: "https://faucet.gno.land",
  // Onyx's minimum gas price is 1ugnot per 1000 gas.
  gasWanted: 40000000,
  gasFee: 50000,
};
