# The target app of the iOS Simulator tests (.github/workflows/test-ios.yml): Apple's own apps can't be attached to, so
# frida-test runs its suites in this one. It is MASTestApp of mas-app-ios, the base app of frooky's iOS target apps, at
# a fixed commit, built for the Simulator with xcodebuild under the bundle ID in APP_ID. Built as arm64, not arm64e,
# unsigned; `make build` needs macOS with Xcode, `make install` a booted simulator.
REPO_URL     := https://github.com/cpholguera/mas-app-ios
REPO_COMMIT  := 448598c8e314c20aab2a48e98ae2c761863f091c
APP_ID       := org.frida-test.target
SCHEME       := MASTestApp

BUILD_DIR    := $(CURDIR)/build
CLONE_DIR    := $(BUILD_DIR)/mas-app-ios
DERIVED_DATA := $(BUILD_DIR)/derived-data
APP_SRC      := $(DERIVED_DATA)/Build/Products/Debug-iphonesimulator/$(SCHEME).app
DIST_DIR     := $(CURDIR)/dist
APP_DST      := $(DIST_DIR)/frida-test-target.app

.PHONY: build install uninstall clean

build:
	rm -rf "$(CLONE_DIR)"
	git init -q "$(CLONE_DIR)"
	git -C "$(CLONE_DIR)" fetch -q --depth 1 "$(REPO_URL)" "$(REPO_COMMIT)"
	git -C "$(CLONE_DIR)" checkout -q FETCH_HEAD
	cp "$(CLONE_DIR)/.github/Local.xcconfig.ci" "$(CLONE_DIR)/Local.xcconfig"
	perl -i -pe 's|^(PRODUCT_BUNDLE_IDENTIFIER\s*=\s*).*|$${1}$(APP_ID)|' "$(CLONE_DIR)/Local.xcconfig"
	printf '\nINFOPLIST_KEY_CFBundleDisplayName = frida-test\n' >> "$(CLONE_DIR)/Local.xcconfig"
	cd "$(CLONE_DIR)" && xcodebuild build \
		-project MASTestApp.xcodeproj \
		-scheme "$(SCHEME)" \
		-configuration Debug \
		-destination "generic/platform=iOS Simulator" \
		-derivedDataPath "$(DERIVED_DATA)" \
		ARCHS=arm64 \
		ONLY_ACTIVE_ARCH=NO \
		CODE_SIGN_IDENTITY="" \
		CODE_SIGNING_REQUIRED=NO \
		CODE_SIGNING_ALLOWED=NO
	@archs="$$(lipo -archs "$(APP_SRC)/$(SCHEME)")"; \
		if [ "$$archs" != "arm64" ]; then echo "ERROR: $(APP_SRC) is built for '$$archs', not arm64" >&2; exit 1; fi
	mkdir -p "$(DIST_DIR)"
	rm -rf "$(APP_DST)"
	cp -R "$(APP_SRC)" "$(APP_DST)"
	@echo "Built $(APP_ID) at $(APP_DST)"

install:
	xcrun simctl install booted "$(APP_DST)"

uninstall:
	xcrun simctl uninstall booted "$(APP_ID)"

clean:
	rm -rf "$(BUILD_DIR)" "$(DIST_DIR)"
