{
  description = "Freebuff CLI fork: native herdr reporting, OSC 7501, Termux support";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in
    {
      packages = forAllSystems (system:
        let pkgs = nixpkgs.legacyPackages.${system};
        in {
          freebuff = pkgs.callPackage ./nix/package.nix { };
          default = self.packages.${system}.freebuff;
        });

      apps = forAllSystems (system: {
        freebuff = {
          type = "app";
          program = "${self.packages.${system}.freebuff}/bin/freebuff";
        };
        default = self.apps.${system}.freebuff;
      });
    };
}
