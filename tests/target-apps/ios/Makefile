# The target app of the iOS Simulator tests (.github/workflows/test-ios.yml): Apple's own apps can't be attached to, so
# frida-test runs its suites in this one. It is MASTestApp of mas-app-ios, the base app of frooky's iOS target apps, at
# a fixed commit, built for the Simulator with xcodebuild under the bundle ID in APP_ID. Built as arm64, not arm64e,
# unsigned; `make build` needs macOS with Xcode, `make install` a booted simulator.
#
# GADGET=1 links Frida Gadget of the frida version in package-lock.json into the app, which then listens on
# GADGET_ADDRESS:GADGET_PORT: frida-test reaches it with `-H <address> -n Gadget`, also from another machine, which
# can't attach to a process of the Mac. GADGET_ADDRESS defaults to 127.0.0.1, so the port isn't open to the network;
# pass GADGET_ADDRESS=0.0.0.0 to reach the app from elsewhere, and only in a trusted network: Gadget has no
# authentication.
REPO_URL     := https://github.com/cpholguera/mas-app-ios
REPO_COMMIT  := 448598c8e314c20aab2a48e98ae2c761863f091c
APP_ID       := org.frida-test.target
SCHEME       := MASTestApp

GADGET         ?= 0
GADGET_ADDRESS ?= 127.0.0.1
GADGET_PORT    ?= 27042
FRIDA_VERSION  ?=

BUILD_DIR    := $(CURDIR)/build
CLONE_DIR    := $(BUILD_DIR)/mas-app-ios
DERIVED_DATA := $(BUILD_DIR)/derived-data
APP_SRC      := $(DERIVED_DATA)/Build/Products/Debug-iphonesimulator/$(SCHEME).app
DIST_DIR     := $(CURDIR)/dist
APP_DST      := $(DIST_DIR)/frida-test-target.app
GADGET_DIR   := $(BUILD_DIR)/gadget
GADGET_DYLIB := $(GADGET_DIR)/FridaGadget.dylib

.PHONY: build install uninstall clean

build:
	rm -rf "$(CLONE_DIR)"
	git init -q "$(CLONE_DIR)"
	git -C "$(CLONE_DIR)" fetch -q --depth 1 "$(REPO_URL)" "$(REPO_COMMIT)"
	git -C "$(CLONE_DIR)" checkout -q FETCH_HEAD
	cp "$(CLONE_DIR)/.github/Local.xcconfig.ci" "$(CLONE_DIR)/Local.xcconfig"
	perl -i -pe 's|^(PRODUCT_BUNDLE_IDENTIFIER\s*=\s*).*|$${1}$(APP_ID)|' "$(CLONE_DIR)/Local.xcconfig"
	printf '\nINFOPLIST_KEY_CFBundleDisplayName = frida-test\n' >> "$(CLONE_DIR)/Local.xcconfig"
ifeq ($(GADGET),1)
	staged="$$(python3 "$(CURDIR)/stage_gadget.py" "$(GADGET_DIR)" "$(FRIDA_VERSION)")" && cp "$$staged" "$(GADGET_DYLIB)"
	install_name_tool -id @rpath/FridaGadget.dylib "$(GADGET_DYLIB)"
# Local.xcconfig is applied at both project and target level, so no $(inherited) on the linker flags.
	printf 'OTHER_LDFLAGS = -Wl,-needed_library,"%s"\n' "$(GADGET_DYLIB)" >> "$(CLONE_DIR)/Local.xcconfig"
ifeq ($(filter 127.0.0.1 localhost ::1,$(GADGET_ADDRESS)),)
	printf 'INFOPLIST_KEY_NSLocalNetworkUsageDescription = Frida Gadget local network listener\n' >> "$(CLONE_DIR)/Local.xcconfig"
endif
endif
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
ifeq ($(GADGET),1)
# Xcode puts the app's code, and with it the linker flags, into MASTestApp.debug.dylib of a Debug build.
	@otool -L "$(APP_DST)/$(SCHEME)" "$(APP_DST)/$(SCHEME).debug.dylib" 2>/dev/null | grep -q "@rpath/FridaGadget.dylib" || \
		{ echo "ERROR: FridaGadget.dylib is not linked into $(APP_DST)" >&2; exit 1; }
	mkdir -p "$(APP_DST)/Frameworks"
	cp "$(GADGET_DYLIB)" "$(APP_DST)/Frameworks/FridaGadget.dylib"
# In the root of the app, where Gadget looks after Frameworks/: installd rejects files in Frameworks/ that are not code.
	printf '{\n  "interaction": { "type": "listen", "address": "%s", "port": %s, "on_load": "resume" },\n  "code_signing": "optional"\n}\n' \
		"$(GADGET_ADDRESS)" "$(GADGET_PORT)" > "$(APP_DST)/FridaGadget.config"
# ad hoc: the Simulator doesn't load an unsigned dylib into the app
	find "$(APP_DST)" -name '*.dylib' -exec codesign --force --sign - --timestamp=none {} +
	codesign --force --sign - --timestamp=none "$(APP_DST)"
	@echo "Frida Gadget listens on $(GADGET_ADDRESS):$(GADGET_PORT)"
endif
	@echo "Built $(APP_ID) at $(APP_DST)"

install:
	xcrun simctl install booted "$(APP_DST)"

uninstall:
	xcrun simctl uninstall booted "$(APP_ID)"

clean:
	rm -rf "$(BUILD_DIR)" "$(DIST_DIR)"
