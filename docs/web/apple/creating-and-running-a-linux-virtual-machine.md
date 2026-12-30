---
title: "Creating and Running a Linux Virtual Machine"
url: https://developer.apple.com/documentation/virtualization/creating-and-running-a-linux-virtual-machine
created_at: 2026-12-30T12:30:28-03:00
updated_at: 2026-12-30T12:30:28-03:00
tool: docs/web/tools/apple-developer.md
---

# Creating and Running a Linux Virtual Machine

Apple's page, in Codeman's words: only what running a Linux of the app's own relies on.

- The Virtualization framework runs Linux on Intel and on Apple silicon. Each needs a kernel and a RAM disk for its own processor, so an app for both carries, or gets, two sets ("Obtain the Kernel and RAM Disk Images").
- The kernel and the RAM disk can be resources of the app, or images that the person downloads and saves ("Obtain the Kernel and RAM Disk Images").
- The devices of a virtual machine, such as its network, are chosen before it starts ("Add Devices to Your VM").
