# The target app of the iOS tests: Apple's own apps can't be attached to, so frida-test runs its suites in this one. It
# is MASTestApp of mas-app-ios, the base app of frooky's iOS target apps, at a fixed commit, built with xcodebuild under
# the bundle ID in APP_ID, as arm64, not arm64e. `make build` needs macOS with Xcode.
#
# PLATFORM=simulator (the default) builds an unsigned app for the Simulator, which `make install` puts into the booted
# one. The apps with and without Gadget have files of their own in dist/, so pass GADGET=1 to `make install` too. PLATFORM=device builds for an iPhone and signs with the Apple Development identity of TEAM_ID, by default the
# team last selected in Xcode; `make install PLATFORM=device` installs on the connected iPhone, or on DEVICE_UDID.
#
# GADGET=1 links Frida Gadget of the frida version in package-lock.json into the app, which then listens on
# GADGET_ADDRESS:GADGET_PORT: frida-test reaches it with `-H <address> -n Gadget`, also from another machine, which
# can't attach to a process of the Mac, and on an iPhone without a jailbreak. GADGET_ADDRESS defaults to 127.0.0.1, so
# the port isn't open to the network; pass GADGET_ADDRESS=0.0.0.0 to reach the app from elsewhere, which an iPhone
# always is, and only in a trusted network: Gadget has no authentication.
REPO_URL     := https://github.com/cpholguera/mas-app-ios
REPO_COMMIT  := 448598c8e314c20aab2a48e98ae2c761863f091c
APP_ID       := org.frida-test.target
SCHEME       := MASTestApp

PLATFORM       ?= simulator
GADGET         ?= 0
GADGET_ADDRESS ?= 127.0.0.1
GADGET_PORT    ?= 27042
FRIDA_VERSION  ?=
TEAM_ID        ?= $(shell defaults read com.apple.dt.Xcode IDEProvisioningTeamManagerLastSelectedTeamID 2>/dev/null)
DEVICE_UDID    ?=

ifeq ($(filter simulator device,$(PLATFORM)),)
  $(error PLATFORM must be simulator or device, not '$(PLATFORM)')
endif

BUILD_DIR    := $(CURDIR)/build
CLONE_DIR    := $(BUILD_DIR)/mas-app-ios
DERIVED_DATA := $(BUILD_DIR)/derived-data
DIST_DIR     := $(CURDIR)/dist
GADGET_DIR   := $(BUILD_DIR)/gadget-$(PLATFORM)
GADGET_DYLIB := $(GADGET_DIR)/FridaGadget.dylib
ENTITLEMENTS := $(BUILD_DIR)/app.entitlements

ifeq ($(PLATFORM),simulator)
  APP_SRC      := $(DERIVED_DATA)/Build/Products/Debug-iphonesimulator/$(SCHEME).app
  APP_DST      := $(DIST_DIR)/frida-test-target$(if $(filter 1,$(GADGET)),-gadget).app
  DESTINATION  := generic/platform=iOS Simulator
  SIGNING      := CODE_SIGN_IDENTITY="" CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=NO
  CODE_SIGNING := optional
  # ad hoc: the Simulator doesn't load an unsigned dylib into the app
  IDENTITY     := -
else
  APP_SRC      := $(DERIVED_DATA)/Build/Products/Debug-iphoneos/$(SCHEME).app
  APP_DST      := $(DIST_DIR)/frida-test-target-device.app
  DESTINATION  := generic/platform=iOS
  SIGNING      := -allowProvisioningUpdates CODE_SIGN_STYLE=Automatic CODE_SIGN_IDENTITY="Apple Development" DEVELOPMENT_TEAM="$(TEAM_ID)"
  # On a non-jailbroken iPhone without a debugger, code_signing=optional triggers an unserviced brk #1337 in FridaGadget's dyld initializer.
  CODE_SIGNING := required
endif

.PHONY: build install uninstall clean

build:
ifeq ($(PLATFORM),device)
	@[ -n "$(TEAM_ID)" ] || { echo "ERROR: a build for an iPhone needs TEAM_ID=<10-character Apple team ID>, or a team selected in Xcode (Settings, Accounts)" >&2; exit 1; }
endif
	rm -rf "$(CLONE_DIR)"
	git init -q "$(CLONE_DIR)"
	git -C "$(CLONE_DIR)" fetch -q --depth 1 "$(REPO_URL)" "$(REPO_COMMIT)"
	git -C "$(CLONE_DIR)" checkout -q FETCH_HEAD
	cp "$(CLONE_DIR)/.github/Local.xcconfig.ci" "$(CLONE_DIR)/Local.xcconfig"
	perl -i -pe 's|^(PRODUCT_BUNDLE_IDENTIFIER\s*=\s*).*|$${1}$(APP_ID)|' "$(CLONE_DIR)/Local.xcconfig"
	printf '\nINFOPLIST_KEY_CFBundleDisplayName = frida-test\n' >> "$(CLONE_DIR)/Local.xcconfig"
ifeq ($(GADGET),1)
	staged="$$(python3 "$(CURDIR)/stage_gadget.py" "$(GADGET_DIR)" "$(PLATFORM)" "$(FRIDA_VERSION)")" && cp "$$staged" "$(GADGET_DYLIB)"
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
		-destination "$(DESTINATION)" \
		-derivedDataPath "$(DERIVED_DATA)" \
		ARCHS=arm64 \
		ONLY_ACTIVE_ARCH=NO \
		$(SIGNING)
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
	printf '{\n  "interaction": { "type": "listen", "address": "%s", "port": %s, "on_load": "resume" },\n  "code_signing": "%s"\n}\n' \
		"$(GADGET_ADDRESS)" "$(GADGET_PORT)" "$(CODE_SIGNING)" > "$(APP_DST)/FridaGadget.config"
# An app in the background would keep the port, so that the Gadget of the next one can't listen.
	python3 "$(CURDIR)/stage_gadget.py" --exit-on-suspend "$(APP_DST)"
# The app changed after Xcode signed it: sign the Gadget, and the app again with the exact identity and entitlements Xcode gave it.
ifeq ($(PLATFORM),device)
	cert_dir="$$(mktemp -d)" && trap 'rm -rf "$$cert_dir"' EXIT && \
		codesign -d --extract-certificates="$$cert_dir/cert-" "$(APP_SRC)" 2>/dev/null && \
		identity="$$(openssl x509 -inform DER -in "$$cert_dir/cert-0" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')" && \
		[ -n "$$identity" ] && \
		find "$(APP_DST)" -name '*.dylib' -exec codesign --force --sign "$$identity" --timestamp=none {} + && \
		codesign -d --entitlements - --xml "$(APP_SRC)" > "$(ENTITLEMENTS)" && \
		codesign --force --sign "$$identity" --timestamp=none --entitlements "$(ENTITLEMENTS)" "$(APP_DST)"
	codesign --verify --deep --strict "$(APP_DST)"
else
	find "$(APP_DST)" -name '*.dylib' -exec codesign --force --sign "$(IDENTITY)" --timestamp=none {} +
	codesign --force --sign "$(IDENTITY)" --timestamp=none "$(APP_DST)"
endif
	@echo "Frida Gadget listens on $(GADGET_ADDRESS):$(GADGET_PORT)"
endif
	@echo "Built $(APP_ID) at $(APP_DST)"

install:
ifeq ($(PLATFORM),simulator)
	xcrun simctl terminate booted "$(APP_ID)" >/dev/null 2>&1 || true
	xcrun simctl install booted "$(APP_DST)"
else
	xcrun devicectl device install app --device "$(or $(DEVICE_UDID),$(shell python3 "$(CURDIR)/stage_gadget.py" --connected-iphone))" "$(APP_DST)"
endif

uninstall:
ifeq ($(PLATFORM),simulator)
	xcrun simctl uninstall booted "$(APP_ID)"
else
	xcrun devicectl device uninstall app --device "$(or $(DEVICE_UDID),$(shell python3 "$(CURDIR)/stage_gadget.py" --connected-iphone))" "$(APP_ID)"
endif

clean:
	rm -rf "$(BUILD_DIR)" "$(DIST_DIR)"
