{
  description = "Pinned Node.js environment for the Blume documentation site, and Lean 4 for proofs/";

  inputs.nixpkgs.url = "github:nixos/nixpkgs/nixos-25.11";

  outputs = { self, nixpkgs }:
    let
      systems = [ "aarch64-darwin" "aarch64-linux" "x86_64-darwin" "x86_64-linux" ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in
    {
      devShells = forAllSystems (system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          default = pkgs.mkShell {
            packages = [ pkgs.nodejs_22 ];
          };
          # Separate because the Lean toolchain takes about 2.6 GiB: `nix develop .#lean`.
          lean = pkgs.mkShell {
            packages = [ pkgs.lean4 ];
          };
        });
    };
}
